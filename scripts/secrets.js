#!/usr/bin/env node
'use strict';
// CC Secrets command line. Claude runs this for /secrets (see
// skills/secrets/SKILL.md); people can run it too. No command prints a
// secret's value: `run` gives the values to one command and masks them in its
// output, and `show` shows one in a window.
//
//   node secrets.js [--root DIR] [--session ID] <command> [args]

const fs = require('node:fs');
const path = require('node:path');
const { resolve, SecretsError, ON_WINDOWS, WINDOWS_ONLY } = require('./lib/where');
const vault = require('./lib/vault');
const prompt = require('./lib/prompt');
const runner = require('./lib/runner');

const HELP = `CC Secrets: API keys and other secrets for Claude Code, encrypted on this
computer and given to commands as environment variables. Three scopes:
  chat     this chat only                  (wins when names clash)
  project  every chat in this project      (its desktop sidebar group, or its folder)
  global   every chat

Usage: node secrets.js [--root DIR] [--session ID] <command> [args]

Commands:
  list                          the names in each scope (never the values)
  run -- <command>              run a command with the secrets set as
                                environment variables; values in its output
                                are replaced by [NAME]
      --shell bash|powershell       the shell that runs it (default: powershell
                                    on Windows, bash elsewhere)
      --stdin                       read the command from standard input, for
                                    one with quotes, $ or several lines
      --input NAME[,NAME]           give these values to the command on its
                                    standard input, one per line, for a
                                    program that reads a password there
  request <NAME>                open a window to type the value, then save it
      --scope chat|project|global   where to save it (default: project); the
                                    window lets the person change it
  generate <NAME>               make a random password and save it unseen
      --length N                    12 to 128 characters (default: 32)
      --scope chat|project|global   (default: project)
  show <NAME>                   show the value to the person in a window, to
                                copy or write down (it is not printed)
      --scope chat|project|global   which copy, when more than one scope has it
  set <NAME> --stdin            save a value read from standard input
      --scope chat|project|global   (default: project)
  remove <NAME>                 delete a secret
      --scope chat|project|global   which copy, when more than one scope has it
  move <NAME> --to chat|project|global
      --from chat|project|global    which copy, when more than one scope has it
  import <FILE>                 save every NAME=value line of a .env file
      --scope chat|project|global   (default: project)
  context                       the text Claude gets when a chat starts

--root is the chat's folder (default: $CLAUDE_PROJECT_DIR, then the current
folder). --session is the chat's session ID; chat secrets and sidebar-group
projects need it.

For the plugin itself: list --json prints the names as data; run --command64
B64 takes the command as base64 (UTF-8); and --no-snapshot leaves the record
of what Claude was last told alone.`;

const VALUE_OPTIONS = new Set(['root', 'session', 'scope', 'to', 'from', 'shell', 'input', 'length', 'command64']);
const FLAG_OPTIONS = new Set(['stdin', 'help', 'json', 'no-snapshot']);

function parseArgs(argv) {
  const opts = {};
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      words.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h') {
      opts.help = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      words.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const key = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (FLAG_OPTIONS.has(key)) {
      opts[key] = true;
    } else if (VALUE_OPTIONS.has(key)) {
      const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
      if (value === undefined) throw new SecretsError(`--${key} needs a value.`);
      opts[key] = value;
    } else {
      throw new SecretsError(`Unknown option --${key}. Run with --help for usage.`);
    }
  }
  return { opts, words };
}

function slash(p) {
  return p.split(path.sep).join('/');
}

// The command line Claude should use in this chat, with absolute paths so it
// works from any folder and without node on PATH.
function commandPrefix(root, sessionId) {
  const parts = [`"${slash(process.execPath)}"`, `"${slash(path.join(__dirname, 'secrets.js'))}"`];
  parts.push(`--root "${slash(root)}"`);
  if (sessionId) parts.push(`--session ${sessionId}`);
  return parts.join(' ');
}

function needName(name, command) {
  if (!name) throw new SecretsError(`Which secret? Example: ${command} STRIPE_API_KEY`);
  return name;
}

// What the window's "Save To" list shows for each scope.
const WINDOW_LABELS = {
  chat: (where) => (where.chatTitle ? `This Chat: ${where.chatTitle}` : 'This Chat'),
  project: (where) => `Project: ${where.project.name}`,
  global: () => 'Global (Every Chat)',
};

// The plugin's "Load secrets into every command" option, as hooks see it.
function autoLoad(env = process.env) {
  return /^(true|1|yes|on)$/i.test(env.CLAUDE_PLUGIN_OPTION_AUTO_LOAD || '');
}

// `run`: the one command that is not a single answer. Resolves to the exit
// code of the command it ran.
async function runCommand(argv, env = process.env, io = {}) {
  const { opts, words } = parseArgs(argv);
  const where = resolve({ sessionId: opts.session || null, cwd: opts.root || env.CLAUDE_PROJECT_DIR || process.cwd(), env });
  let command = words.slice(1).join(' ');
  if (opts.command64) command = Buffer.from(opts.command64, 'base64').toString('utf8');
  else if (opts.stdin) command = fs.readFileSync(0, 'utf8');
  // A PowerShell pipe can start the text with a byte order mark.
  command = command.replace(/^\uFEFF/, '');
  const { values, problems } = vault.values(where);
  const err = io.stderr || process.stderr;
  for (const problem of problems) err.write(`CC Secrets: ${problem}.\n`);
  let input = null;
  if (opts.input) {
    const names = opts.input.split(',').map((n) => n.trim()).filter(Boolean);
    for (const name of names) {
      if (!Object.hasOwn(values, name)) throw new SecretsError(`There's no secret named ${name} for this chat. Run list to see the names.`);
    }
    input = names.map((name) => `${values[name]}\n`).join('');
  }
  return runner.run({ shell: opts.shell || 'powershell', command, values, input, env, ...io });
}

// --- commands -------------------------------------------------------------

function run(argv, env = process.env, { ask = prompt.ask, show = prompt.show } = {}) {
  const { opts, words } = parseArgs(argv);
  const [command = 'list', ...rest] = words;
  if (opts.help || command === 'help') return HELP;
  if (!ON_WINDOWS) throw new SecretsError(WINDOWS_ONLY);

  const where = resolve({
    sessionId: opts.session || null,
    cwd: opts.root || env.CLAUDE_PROJECT_DIR || process.cwd(),
    env,
  });
  const scope = opts.scope ? vault.parseScope(opts.scope) : null;

  let output;
  switch (command) {
    case 'list':
    case 'ls':
      output = opts.json ? JSON.stringify(vault.viewData(where)) : vault.listText(where);
      break;
    case 'context':
      output = vault.contextText(where, commandPrefix(where.cwd, where.sessionId), { autoLoad: autoLoad(env) });
      break;
    case 'request':
    case 'add': {
      const name = vault.checkName(needName(rest[0], 'request'));
      const answer = ask({
        name,
        scopes: where.scopes.map((s) => ({ scope: s.scope, label: WINDOW_LABELS[s.scope](where) })),
        selected: scope || 'project',
      });
      output = answer
        ? vault.setSecret(where, vault.parseScope(answer.scope), name, answer.value)
        : `No value was entered for ${name}, so nothing was saved.`;
      break;
    }
    case 'generate':
      output = vault.generateSecret(where, scope || 'project', needName(rest[0], 'generate'), opts.length === undefined ? 32 : Number(opts.length));
      break;
    case 'show':
    case 'reveal': {
      const found = vault.reveal(where, needName(rest[0], 'show'), scope);
      show(found);
      output = `Showed ${found.name} to the user in a window. Its value was not printed.`;
      break;
    }
    case 'set': {
      const name = needName(rest[0], 'set');
      if (!opts.stdin) {
        throw new SecretsError('set reads the value from standard input: add --stdin. To type it in a window instead, use request.');
      }
      output = vault.setSecret(where, scope || 'project', name, fs.readFileSync(0, 'utf8'));
      break;
    }
    case 'remove':
    case 'rm':
    case 'delete':
      output = vault.removeSecret(where, needName(rest[0], 'remove'), scope);
      break;
    case 'move': {
      // Accepts "move NAME --to global" and "move NAME to global".
      const name = needName(rest[0], 'move');
      const to = opts.to || rest.slice(1).filter((w) => !/^to$/i.test(w))[0];
      if (!to) throw new SecretsError('Move it where? Add --to chat, --to project or --to global.');
      output = vault.moveSecret(where, name, vault.parseScope(to), opts.from ? vault.parseScope(opts.from) : null);
      break;
    }
    case 'import': {
      const file = rest[0];
      if (!file) throw new SecretsError('Which file? Example: import .env --scope project');
      let text;
      try {
        text = fs.readFileSync(path.resolve(where.cwd, file), 'utf8');
      } catch (err) {
        throw new SecretsError(`Couldn't read ${file}: ${err.message}`);
      }
      output = vault.importEnv(where, scope || 'project', text);
      break;
    }
    default:
      throw new SecretsError(`Unknown command "${command}". Run with --help for usage.`);
  }
  // Claude has now seen the current names, so the check before the next
  // message doesn't need to repeat them. Not so for the panel's calls.
  if (where.sessionId && !opts['no-snapshot'] && !opts.json) {
    vault.writeSeen(where.home, where.sessionId, vault.capture(where));
  }
  return output;
}

function isRun(argv) {
  try {
    const { opts, words } = parseArgs(argv);
    return words[0] === 'run' && !opts.help;
  } catch {
    return false;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  try {
    if (isRun(argv)) process.exitCode = await runCommand(argv);
    else process.stdout.write(`${run(argv)}\n`);
  } catch (err) {
    process.stderr.write(`Error: ${err instanceof SecretsError ? err.message : err.stack}\n`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { run, runCommand, commandPrefix, slash, autoLoad };
