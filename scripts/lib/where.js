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

// What is known about a chat from last time: { record: the desktop app's
// record file, so the hooks before each message don't search again, title: the
// name Claude Code last gave a hook, for the panel and the command line, which
// aren't given it }. Kept beside the record of what Claude was told, and pruned
// with it. Version 1.0.0 kept a name as { transcript: { title } }.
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
function resolve({ sessionId = null, cwd = process.cwd(), sessionTitle, env = process.env } = {}) {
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
  const { transcript: old, ...next } = cache;
  const title = cleanName(sessionTitle) || cleanName(cache.title) || cleanName(old && old.title);
  if (title) next.title = title;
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
  if (sessionId && !where.chatTitle) where.chatTitle = title;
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

module.exports = { SecretsError, ON_WINDOWS, WINDOWS_ONLY, checkSessionId, claudeDir, homeDir, resolve };
