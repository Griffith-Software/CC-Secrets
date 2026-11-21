'use strict';
// Works out which scopes apply to a chat. The most specific scope wins when
// two secrets share a name:
//
//   chat     <home>/chats/<session id>.json      one chat            (wins)
//   project  <home>/projects/<group id>.json     chats filed in a desktop sidebar group
//            <home>/folders/<hash>.json          chats in no group, by the folder they run in
//   global   <home>/global.json                  every chat
//
// <home> is ~/.claude/cc-secrets ($CC_SECRETS_HOME overrides it). Nothing is
// ever written inside a project folder. Files are named by ID, so renaming a
// chat or a group changes nothing here.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const desktop = require('./desktop');

// Errors the user can fix (bad name, missing session...). The CLI prints the
// message alone, without a stack trace.
class SecretsError extends Error {}

// CC Secrets keeps its key with Windows Data Protection and opens Windows
// windows, so it does nothing on any other system.
const ON_WINDOWS = process.platform === 'win32';
const WINDOWS_ONLY = 'CC Secrets works on Windows only.';

// Claude Code session IDs are UUIDs. Anything that could leave a folder
// (slashes, "..") is refused.
const SESSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function checkSessionId(sessionId) {
  if (!SESSION_RE.test(String(sessionId))) {
    throw new SecretsError(`"${sessionId}" isn't a valid chat session ID.`);
  }
  return String(sessionId);
}

function claudeDir(env) {
  return env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

function homeDir(env = process.env) {
  return env.CC_SECRETS_HOME || path.join(claudeDir(env), 'cc-secrets');
}

function cleanName(name) {
  return typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() || null : null;
}

// What was found about a chat last time, so the hooks before each message
// don't search again: { record: the desktop app's record file, transcript:
// { file, offset, title } }. Kept beside the record of what Claude was told,
// and pruned with it.
function cacheFile(home, sessionId) {
  return path.join(home, '.sessions', `${sessionId}.cache.json`);
}

function readCache(home, sessionId) {
  try {
    const data = JSON.parse(fs.readFileSync(cacheFile(home, sessionId), 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function writeCache(home, sessionId, data) {
  try {
    fs.mkdirSync(path.join(home, '.sessions'), { recursive: true });
    fs.writeFileSync(cacheFile(home, sessionId), JSON.stringify(data));
  } catch {
    // Only costs a search next time.
  }
}

const TITLE_MARK = Buffer.from('"type":"custom-title"');
const CHUNK = 1 << 20;

// The newest name Claude Code recorded in the chat's transcript, if any. A
// transcript only grows, so only what was added since last time is read:
// `seen` is { file, offset, title } from the last call, and the result is
// the same shape for the next one.
function transcriptTitle(file, seen = {}) {
  if (!file) return { file, offset: 0, title: null };
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return { file, offset: 0, title: null };
  }
  try {
    const size = fs.fstatSync(fd).size;
    const resume = seen.file === file && Number.isInteger(seen.offset) && seen.offset <= size;
    let title = resume ? seen.title || null : null;
    const titleIn = (line) => {
      if (!line.includes(TITLE_MARK)) return null;
      try {
        return cleanName(JSON.parse(line.toString('utf8')).customTitle);
      } catch {
        return null; // not a whole record
      }
    };
    let carry = Buffer.alloc(0);
    const buf = Buffer.alloc(CHUNK);
    let at = resume ? seen.offset : 0;
    while (at < size) {
      const got = fs.readSync(fd, buf, 0, Math.min(CHUNK, size - at), at);
      if (!got) break;
      at += got;
      const data = Buffer.concat([carry, buf.subarray(0, got)]);
      let lineStart = 0;
      for (let nl = data.indexOf(10); nl !== -1; nl = data.indexOf(10, lineStart)) {
        title = titleIn(data.subarray(lineStart, nl)) || title;
        lineStart = nl + 1;
      }
      carry = Buffer.from(data.subarray(lineStart));
    }
    // A last line still being written counts now, and is read again next
    // time, when it is whole.
    return { file, offset: at - carry.length, title: titleIn(carry) || title };
  } finally {
    fs.closeSync(fd);
  }
}

// A file name that is safe on every system, from an ID that may hold anything.
function safeId(id) {
  const text = String(id);
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(text) ? text : crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
}

// One folder, one file: the same folder spelled another way (case, slashes)
// is the same project on Windows.
function folderId(dir) {
  const full = path.resolve(dir);
  return crypto.createHash('sha256').update(full.toLowerCase()).digest('hex').slice(0, 32);
}

// { sessionId, cwd, home, project: { kind, id, name }, chatTitle, warnings,
//   scopes: [{ scope, label, file }] } with scopes most specific first.
function resolve({ sessionId = null, cwd = process.cwd(), sessionTitle, transcriptPath, env = process.env } = {}) {
  if (sessionId) checkSessionId(sessionId);
  const where = {
    sessionId: sessionId || null,
    cwd: path.resolve(cwd),
    home: homeDir(env),
    project: null,
    chatTitle: null,
    warnings: [],
    scopes: [],
  };
  const cache = sessionId ? readCache(where.home, sessionId) : {};
  const next = { ...cache };
  const info = sessionId ? desktop.lookup(sessionId, { env, hint: typeof cache.record === 'string' ? cache.record : undefined }) : null;
  if (info) {
    next.record = info.recordFile || undefined;
    where.chatTitle = cleanName(info.title);
    if (info.warning) where.warnings.push(`${info.warning}, so this chat uses its folder's project secrets.`);
  }
  where.project =
    info && info.group
      ? { kind: 'group', id: info.group.id, name: cleanName(info.group.name) || 'Unnamed group' }
      : { kind: 'folder', id: where.cwd, name: path.basename(where.cwd) || where.cwd };
  if (sessionId && !where.chatTitle) where.chatTitle = cleanName(sessionTitle);
  if (sessionId && !where.chatTitle && transcriptPath) {
    next.transcript = transcriptTitle(transcriptPath, cache.transcript || {});
    where.chatTitle = next.transcript.title;
  }
  if (sessionId && JSON.stringify(next) !== JSON.stringify(cache)) writeCache(where.home, sessionId, next);

  if (sessionId) {
    where.scopes.push({
      scope: 'chat',
      label: where.chatTitle ? `this chat (${where.chatTitle})` : 'this chat',
      file: path.join(where.home, 'chats', `${sessionId}.json`),
    });
  }
  where.scopes.push(
    where.project.kind === 'group'
      ? {
          scope: 'project',
          label: `project "${where.project.name}"`,
          file: path.join(where.home, 'projects', `${safeId(where.project.id)}.json`),
        }
      : {
          scope: 'project',
          label: `project "${where.project.name}" (folder)`,
          file: path.join(where.home, 'folders', `${folderId(where.cwd)}.json`),
        },
  );
  where.scopes.push({ scope: 'global', label: 'global', file: path.join(where.home, 'global.json') });
  return where;
}

module.exports = { SecretsError, ON_WINDOWS, WINDOWS_ONLY, checkSessionId, claudeDir, homeDir, resolve, transcriptTitle };
