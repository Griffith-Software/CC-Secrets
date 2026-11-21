'use strict';
// Shared test helpers. Every test gets its own throwaway "world": a chat
// folder, a secrets home, a fake desktop app and a fake Claude config folder,
// so nothing ever touches the real ~/.claude or desktop app settings. Every
// value in these tests is made up.
//
// The master key is kept by the operating system's own protection, as in real
// use. On Windows it is a file inside the throwaway home; on macOS and Linux
// each home gets its own keychain item, which is why the tests that save
// values are skipped where no keychain tool is found.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolve } = require('../scripts/lib/where');

const PLUGIN = path.resolve(__dirname, '..');
const CLI = path.join(PLUGIN, 'scripts', 'secrets.js');
const SESSION_START = path.join(PLUGIN, 'scripts', 'session-start.js');
const PROMPT_CHECK = path.join(PLUGIN, 'scripts', 'prompt-check.js');
const PRE_TOOL = path.join(PLUGIN, 'scripts', 'pre-tool.js');
const POST_TOOL = path.join(PLUGIN, 'scripts', 'post-tool.js');
const SESSION = '11111111-2222-3333-4444-555555555555';
const GROUPS = [
  { id: 'cg-apps', name: 'Apps' },
  { id: 'cg-web', name: 'Websites' },
];

function world(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-secrets-test-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const w = {
    base,
    root: path.join(base, 'My Project'),
    home: path.join(base, 'home'),
    desktop: path.join(base, 'desktop'),
    claude: path.join(base, 'claude'),
  };
  fs.mkdirSync(w.root, { recursive: true });
  w.env = {
    CC_SECRETS_HOME: w.home,
    CC_SECRETS_DESKTOP_DIR: w.desktop,
    CLAUDE_CONFIG_DIR: w.claude,
    CLAUDE_PROJECT_DIR: '',
    CLAUDE_PLUGIN_OPTION_AUTO_LOAD: '',
    // Tests run from a desktop app chat would otherwise inherit these and
    // look at the real app.
    CLAUDE_CODE_ENTRYPOINT: '',
    CLAUDE_CODE_EXECPATH: '',
    CLAUDE_CODE_HOST_SESSION_ID: '',
    CLAUDE_CODE_SESSION_ID: '',
  };
  return w;
}

// Makes the chat a desktop app chat with this name, filed under `group` (an
// ID from `groups`, or none).
function desktopChat(w, { sessionId = SESSION, local = 'local_1', title = null, group = null, groups = GROUPS } = {}) {
  const dir = path.join(w.desktop, 'claude-code-sessions', 'acct', 'org');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${local}.json`), JSON.stringify({ sessionId: local, cliSessionId: sessionId, title }));
  const configFile = path.join(w.desktop, 'claude_desktop_config.json');
  let config = {};
  try {
    config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  } catch {
    // first chat
  }
  const scopes = (((config.preferences ||= {}).epitaxyPrefs ||= {})['dframe-group-scopes'] ||= {});
  const scope = (scopes['acct/org'] ||= { groups: [], assignments: {} });
  scope.groups = groups;
  if (group) scope.assignments[`code:${local}`] = group;
  else delete scope.assignments[`code:${local}`];
  fs.writeFileSync(configFile, JSON.stringify(config));
}

function where(w, opts = {}) {
  return resolve({ sessionId: SESSION, cwd: w.root, env: { ...w.env }, ...opts });
}

function run(script, args, w, { input, env } = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    input,
    encoding: 'utf8',
    env: { ...process.env, ...w.env, ...env },
  });
  return { code: result.status, out: result.stdout.trim(), err: result.stderr.trim() };
}

function cli(w, args, { input, session = SESSION, env } = {}) {
  const base = ['--root', w.root];
  if (session) base.push('--session', session);
  return run(CLI, [...base, ...args], w, { input, env });
}

// Saves a made-up value and fails the test if that didn't work.
function save(w, name, value, scope = 'project') {
  const r = cli(w, ['set', name, '--stdin', '--scope', scope], { input: value });
  if (r.code !== 0) throw new Error(`set ${name} failed: ${r.err}`);
  return r.out;
}

// Runs a hook script with JSON input and returns its parsed output (or null
// when it printed nothing).
function hook(script, w, input, env) {
  const r = run(script, [], w, { input: typeof input === 'string' ? input : JSON.stringify(input), env });
  if (r.code !== 0) throw new Error(`hook exited ${r.code}: ${r.err}`);
  return r.out ? JSON.parse(r.out) : null;
}

function findOnPath(name) {
  const exts = process.platform === 'win32' ? ['.exe', ''] : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // keep looking
      }
    }
  }
  return null;
}

// CC Secrets runs on Windows only. Tests that save values pass
// `{ skip: !canKeepKey }`.
const canKeepKey = process.platform === 'win32';

// Every file under a folder, as text, for checking no value was written out.
function allText(dir) {
  let text = '';
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    text += entry.isDirectory() ? allText(full) : fs.readFileSync(full, 'utf8');
  }
  return text;
}

module.exports = {
  PLUGIN,
  CLI,
  SESSION_START,
  PROMPT_CHECK,
  PRE_TOOL,
  POST_TOOL,
  SESSION,
  world,
  desktopChat,
  where,
  cli,
  save,
  hook,
  findOnPath,
  canKeepKey,
  allText,
};
