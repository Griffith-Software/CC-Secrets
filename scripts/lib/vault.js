'use strict';
// The secrets store. One JSON file per scope (see where.js), holding each
// secret's name in the clear and its value encrypted with AES-256-GCM under
// the master key (see keychain.js):
//
//   { "version": 1, "scope": "project", "label": "...",
//     "secrets": { "STRIPE_KEY": { "value": "<base64 iv|tag|ciphertext>", "updated": "<ISO date>" } } }
//
// Listing names never needs the key; only reading or saving a value does.
// When two scopes hold the same name, the most specific wins: chat, then
// project, then global.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const keychain = require('./keychain');
const { withLock } = require('./lock');
const { SecretsError } = require('./where');

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
// Names that would break the commands they are loaded into, or Claude Code.
const RESERVED = new Set([
  'PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'USERNAME', 'USER', 'SHELL', 'PWD', 'OLDPWD', 'IFS', 'TEMP', 'TMP', 'TMPDIR',
  'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES', 'PSMODULEPATH', 'LD_PRELOAD', 'NODE_OPTIONS',
]);
const RESERVED_PREFIX = /^(CLAUDE|CC_SECRETS)_|^CLAUDECODE$|^__proto__$/i;

const SCOPE_WORDS = {
  chat: 'chat',
  session: 'chat',
  project: 'project',
  group: 'project',
  folder: 'project',
  global: 'global',
  all: 'global',
  everywhere: 'global',
  'every-chat': 'global',
};

function parseScope(raw) {
  const word = String(raw).toLowerCase().replace(/^this[\s_-]*/, '');
  if (SCOPE_WORDS[word]) return SCOPE_WORDS[word];
  throw new SecretsError(`Unknown scope "${raw}". Use chat, project or global.`);
}

function checkName(raw) {
  const name = String(raw || '').trim();
  if (!NAME_RE.test(name)) {
    throw new SecretsError(`"${name}" can't be a secret name. Use letters, digits and underscores, starting with a letter or underscore, like STRIPE_API_KEY.`);
  }
  if (RESERVED.has(name.toUpperCase()) || RESERVED_PREFIX.test(name)) {
    throw new SecretsError(`${name} is a name the system uses itself, so it can't be a secret name.`);
  }
  return name;
}

function checkValue(raw) {
  // A PowerShell pipe can put a byte order mark at the start.
  const value = String(raw == null ? '' : raw).replace(/^\uFEFF/, '').replace(/\r?\n$/, '');
  if (!value) throw new SecretsError('The value is empty.');
  if (value.includes('\0')) throw new SecretsError("The value can't hold a NUL character.");
  return value;
}

function scopeOf(where, scope) {
  const found = where.scopes.find((s) => s.scope === scope);
  if (!found) throw new SecretsError('Chat secrets need the chat\'s session ID (--session).');
  return found;
}

// --- files ---------------------------------------------------------------

function readDoc(entry) {
  let text;
  try {
    text = fs.readFileSync(entry.file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { secrets: Object.create(null) };
    throw new SecretsError(`Couldn't read ${entry.file}: ${err.message}`);
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new SecretsError(`${entry.file} isn't valid JSON. Fix or remove it; its secrets can't be read as it is.`);
  }
  // No prototype, so names like constructor or toString are only ever
  // secrets that were saved.
  const secrets = Object.create(null);
  if (doc && doc.secrets && typeof doc.secrets === 'object') {
    for (const [name, item] of Object.entries(doc.secrets)) {
      if (NAME_RE.test(name) && item && typeof item.value === 'string') secrets[name] = { value: item.value, updated: item.updated || null };
    }
  }
  return { secrets };
}

function writeDoc(entry, doc) {
  const names = Object.keys(doc.secrets).sort();
  if (!names.length) {
    fs.rmSync(entry.file, { force: true });
    return;
  }
  const out = { version: 1, scope: entry.scope, label: entry.label, secrets: Object.create(null) };
  for (const name of names) out.secrets[name] = doc.secrets[name];
  fs.mkdirSync(path.dirname(entry.file), { recursive: true });
  const tmp = `${entry.file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(out, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, entry.file);
}

// --- encryption ----------------------------------------------------------

function seal(key, name, value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(name, 'utf8'));
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

function open(key, name, sealed) {
  const raw = Buffer.from(sealed, 'base64');
  if (raw.length < 28) throw new Error('too short');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(name, 'utf8'));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}

// --- reading -------------------------------------------------------------

// Every scope with its names, most specific first; `shadowed` marks a name a
// more specific scope also has, so this copy isn't the one in use.
function overview(where) {
  const seen = new Set();
  return where.scopes.map((entry) => {
    const doc = readDoc(entry);
    const secrets = Object.keys(doc.secrets)
      .sort()
      .map((name) => {
        const shadowed = seen.has(name);
        return { name, updated: doc.secrets[name].updated, shadowed };
      });
    for (const s of secrets) seen.add(s.name);
    return { scope: entry.scope, label: entry.label, file: entry.file, secrets };
  });
}

// The names in use in this chat: [{ name, scope, label }], sorted by name.
function effective(where) {
  const out = [];
  for (const level of overview(where)) {
    for (const s of level.secrets) if (!s.shadowed) out.push({ name: s.name, scope: level.scope, label: level.label });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// The values in use in this chat: { values: { NAME: value }, problems: [text] }.
// A value that can't be decrypted (a store copied from another computer, a
// damaged file) is left out and reported.
function values(where) {
  const inUse = effective(where);
  const out = { values: Object.create(null), problems: [] };
  if (!inUse.length) return out;
  const key = keychain.readKey(where.home);
  if (!key) {
    out.problems.push(MISSING_KEY);
    return out;
  }
  const docs = new Map(where.scopes.map((entry) => [entry.scope, readDoc(entry)]));
  for (const item of inUse) {
    try {
      out.values[item.name] = open(key, item.name, docs.get(item.scope).secrets[item.name].value);
    } catch {
      out.problems.push(`${item.name} can't be read with this computer's key; save it again`);
    }
  }
  return out;
}

// --- changing ------------------------------------------------------------

// Every scope file in the store, in every chat and project.
function storeFiles(home) {
  const files = [path.join(home, 'global.json')];
  for (const dir of ['chats', 'projects', 'folders']) {
    let names = [];
    try {
      names = fs.readdirSync(path.join(home, dir));
    } catch {
      continue;
    }
    for (const name of names) if (name.endsWith('.json')) files.push(path.join(home, dir, name));
  }
  return files;
}

const MISSING_KEY =
  "the CC Secrets key is missing, so the saved values can't be read. Restore master.key from a backup, or remove the saved secrets and save them again";

// The key for saving. A new key is made only for an empty store: made while
// values are saved, it would lock those values out for good.
function keyForSaving(home) {
  const key = keychain.readKey(home);
  if (key) return key;
  const holding = storeFiles(home).some((file) => {
    try {
      return Object.keys(readDoc({ file }).secrets).length > 0;
    } catch {
      return true;
    }
  });
  if (holding) throw new SecretsError(`${MISSING_KEY[0].toUpperCase()}${MISSING_KEY.slice(1)} (they are in ${home}).`);
  return keychain.ensureKey(home);
}

function setSecret(where, scope, rawName, rawValue) {
  const name = checkName(rawName);
  const value = checkValue(rawValue);
  const entry = scopeOf(where, scope);
  return withLock(where.home, () => {
    const doc = readDoc(entry);
    const replaced = Boolean(doc.secrets[name]);
    doc.secrets[name] = { value: seal(keyForSaving(where.home), name, value), updated: new Date().toISOString() };
    writeDoc(entry, doc);
    return `${replaced ? 'Replaced' : 'Saved'} ${name} in ${entry.label}.`;
  });
}

// The scopes that hold `name`, most specific first.
function holders(where, name) {
  return where.scopes.filter((entry) => readDoc(entry).secrets[name]);
}

function pickHolder(where, name, scope, verb) {
  if (scope) {
    const entry = scopeOf(where, scope);
    if (!readDoc(entry).secrets[name]) throw new SecretsError(`There's no ${name} in ${entry.label}.`);
    return entry;
  }
  const found = holders(where, name);
  if (!found.length) throw new SecretsError(`There's no secret named ${name}. Run list to see the names.`);
  if (found.length > 1) {
    throw new SecretsError(`${name} is saved in ${found.map((e) => e.scope).join(' and ')}. Say which to ${verb} with --scope.`);
  }
  return found[0];
}

// A new random password, saved without anyone seeing it. Letters and digits
// only, so it is safe in any shell, file or tool. Refuses to replace a secret:
// the old value may be the only key to something (a signing keystore).
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

function generateSecret(where, scope, rawName, length = 32) {
  const name = checkName(rawName);
  const size = Number(length);
  if (!Number.isInteger(size) || size < 12 || size > 128) throw new SecretsError('The length must be a whole number from 12 to 128.');
  const entry = scopeOf(where, scope);
  return withLock(where.home, () => {
    if (readDoc(entry).secrets[name]) {
      throw new SecretsError(`${name} is already saved in ${entry.label}. A new password would replace it; remove it first if that's what you want.`);
    }
    let value = '';
    while (value.length < size) {
      // Bytes past the last whole run of the alphabet are thrown away, so
      // every character is equally likely.
      for (const byte of crypto.randomBytes(size * 2)) {
        if (byte < 256 - (256 % ALPHABET.length) && value.length < size) value += ALPHABET[byte % ALPHABET.length];
      }
    }
    setSecret(where, scope, name, value);
    return `Made a new ${size}-character password and saved it as ${name} in ${entry.label}. Its value was not shown.`;
  });
}

// One secret's value, for showing to the person: { value, label }.
function reveal(where, rawName, scope) {
  const name = checkName(rawName);
  const entry = pickHolder(where, name, scope, 'show');
  const key = keychain.readKey(where.home);
  try {
    if (!key) throw new Error('no key');
    return { name, label: entry.label, value: open(key, name, readDoc(entry).secrets[name].value) };
  } catch {
    throw new SecretsError(`${name} can't be read with this computer's key; save it again.`);
  }
}

function removeSecret(where, rawName, scope) {
  const name = checkName(rawName);
  return withLock(where.home, () => {
    const entry = pickHolder(where, name, scope, 'remove');
    const doc = readDoc(entry);
    delete doc.secrets[name];
    writeDoc(entry, doc);
    return `Removed ${name} from ${entry.label}.`;
  });
}

// Moves the encrypted value as it is: the key isn't needed and the value is
// never decrypted.
function moveSecret(where, rawName, toScope, fromScope) {
  const name = checkName(rawName);
  const to = scopeOf(where, toScope);
  return withLock(where.home, () => {
    const from = pickHolder(where, name, fromScope, 'move');
    if (from.scope === to.scope) throw new SecretsError(`${name} is already in ${to.label}.`);
    const source = readDoc(from);
    const target = readDoc(to);
    const replaced = Boolean(target.secrets[name]);
    target.secrets[name] = source.secrets[name];
    writeDoc(to, target);
    delete source.secrets[name];
    writeDoc(from, source);
    return `Moved ${name} from ${from.label} to ${to.label}${replaced ? ', replacing the one there' : ''}.`;
  });
}

// KEY=value lines, as in a .env file: comments and blank lines skipped, an
// optional "export ", quotes around the value taken off.
function parseEnvText(text) {
  const out = [];
  const skipped = [];
  for (const [index, raw] of String(text).replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) {
      skipped.push(`line ${index + 1}`);
      continue;
    }
    let value = match[2];
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.length > 1 && value.endsWith(quote)) {
      value = value.slice(1, -1);
      if (quote === '"') value = value.replace(/\\n/g, '\n').replace(/\\(["\\$])/g, '$1');
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    out.push({ name: match[1], value });
  }
  return { pairs: out, skipped };
}

function importEnv(where, scope, text) {
  const { pairs, skipped } = parseEnvText(text);
  const lines = [];
  for (const { name, value } of pairs) {
    try {
      lines.push(setSecret(where, scope, name, value));
    } catch (err) {
      if (!(err instanceof SecretsError)) throw err;
      lines.push(`Skipped ${name}: ${err.message}`);
    }
  }
  if (skipped.length) lines.push(`Skipped ${skipped.join(', ')}: not a NAME=value line.`);
  if (!lines.length) lines.push('No NAME=value lines found.');
  return lines.join('\n');
}

// --- what Claude last saw ------------------------------------------------

function seenFile(home, sessionId) {
  return path.join(home, '.sessions', `${sessionId}.json`);
}

function capture(where) {
  return Object.fromEntries(effective(where).map((s) => [s.name, s.scope]));
}

function readSeen(home, sessionId) {
  try {
    const data = JSON.parse(fs.readFileSync(seenFile(home, sessionId), 'utf8'));
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

function writeSeen(home, sessionId, seen) {
  const file = seenFile(home, sessionId);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(seen));
  } catch {
    // Only costs a repeated note.
  }
}

function pruneSeen(home, days = 30) {
  const dir = path.join(home, '.sessions');
  const cutoff = Date.now() - days * 86400000;
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    try {
      if (fs.statSync(path.join(dir, name)).mtimeMs < cutoff) fs.rmSync(path.join(dir, name), { force: true });
    } catch {
      // gone already
    }
  }
}

// What changed between two captures, as short lines.
function changes(before, after) {
  const lines = [];
  for (const [name, scope] of Object.entries(after)) {
    if (!Object.hasOwn(before, name)) lines.push(`${name} is now available (${scope}).`);
    else if (before[name] !== scope) lines.push(`${name} now comes from ${scope} (was ${before[name]}).`);
  }
  for (const name of Object.keys(before)) if (!Object.hasOwn(after, name)) lines.push(`${name} is no longer available.`);
  return lines;
}

// --- text ----------------------------------------------------------------

function listText(where) {
  const levels = overview(where);
  const lines = [];
  for (const level of levels) {
    lines.push(`${level.label}:`);
    if (!level.secrets.length) lines.push('  (none)');
    for (const s of level.secrets) {
      lines.push(`  ${s.name}${s.shadowed ? '  (not in use: a more specific scope has this name)' : ''}`);
    }
  }
  lines.push('', 'The most specific scope wins: chat, then project, then global. Values are never shown.');
  for (const warning of where.warnings) lines.push(`Note: ${warning}`);
  return lines.join('\n');
}

function viewData(where) {
  return {
    project: { kind: where.project.kind, name: where.project.name },
    chatTitle: where.chatTitle,
    levels: overview(where).map((level) => ({ scope: level.scope, label: level.label, secrets: level.secrets })),
    notices: where.warnings,
    watch: where.scopes.map((s) => s.file),
  };
}

function summaryText(where) {
  const inUse = effective(where);
  if (!inUse.length) return null;
  const names = inUse.slice(0, 8).map((s) => s.name).join(', ');
  const more = inUse.length > 8 ? `, and ${inUse.length - 8} more` : '';
  return `CC Secrets: ${inUse.length} ${inUse.length === 1 ? 'secret' : 'secrets'} available to commands (${names}${more}).`;
}

function contextText(where, commandPrefix, { autoLoad = false } = {}) {
  const inUse = effective(where);
  const lines = [
    '# CC Secrets',
    '',
    'The user keeps API keys, tokens and passwords in CC Secrets. The values are encrypted on this computer.',
    'You are given the names only, never the values.',
    '',
  ];
  if (inUse.length) {
    lines.push('Secrets saved for this chat:');
    for (const s of inUse) lines.push(`- ${s.name} (${s.label})`);
  } else {
    lines.push('No secrets are saved for this chat yet.');
  }
  lines.push(
    '',
    'The CC Secrets command line for this chat (the cc-secrets `secrets` skill, /secrets, has the details):',
    `  ${commandPrefix} <command> ...`,
    '',
    'Running a command that needs secrets:',
    autoLoad
      ? '- The secrets are set as environment variables in every Bash and PowerShell command you run. Each command runs in a shell of its own, so a cd or a variable does not carry over to the next command.'
      : '- Your ordinary commands do not have the secrets. Pass a command that needs them through `run`:',
  );
  if (!autoLoad) {
    lines.push(
      '    <command line> run --shell bash -- npm run deploy          (from the Bash tool)',
      '    <command line> run --shell powershell -- npm run deploy    (from the PowerShell tool)',
      '  For a command with quotes, $ or several lines, give it on standard input with --stdin (a quoted heredoc).',
    );
  }
  lines.push(
    '- Inside the command, use a secret by its name: $NAME in Bash, $env:NAME in PowerShell, process.env.NAME in code.',
    '- If a value shows up in the output, you are shown [NAME] in its place.',
    '',
    'Rules:',
    '- Never print, echo or log a value, never write one into a file, a command line or the chat, and never ask the user',
    '  to paste one into the chat.',
    '- When a task needs a secret that is not listed, ask for it: `request NAME --scope chat|project|global` opens a',
    '  small window where the user types the value (it waits up to 9.5 minutes: use a 10-minute timeout). You get back only whether it was saved.',
    '- When a new password has to be chosen (a keystore, a database), make it with `generate NAME`; nobody has to type it.',
    '- When a script or tool stops to ask for a password, do not hand the step to the user. Save the password as a secret',
    '  (request or generate), then run the tool through `run`, giving it the password by environment variable (most',
    '  tools have a way, such as keytool -storepass:env NAME) or on standard input with --input NAME.',
  );
  for (const warning of where.warnings) lines.push('', `Note: ${warning}`);
  return lines.join('\n');
}

module.exports = {
  parseScope,
  checkName,
  overview,
  effective,
  values,
  setSecret,
  generateSecret,
  reveal,
  removeSecret,
  moveSecret,
  importEnv,
  parseEnvText,
  capture,
  readSeen,
  writeSeen,
  pruneSeen,
  changes,
  listText,
  viewData,
  summaryText,
  contextText,
};
