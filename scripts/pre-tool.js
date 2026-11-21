#!/usr/bin/env node
'use strict';
const { ON_WINDOWS } = require('./lib/where');
// PreToolUse hook for Bash and PowerShell, used only with the "Load secrets
// into every command" option: when the chat has secrets, the command is
// passed through `secrets.js run`, which gives it the secrets and masks them
// in its output. No value is ever printed for the shell to read.
//
//   Bash        '<node>' '<secrets.js>' run --shell bash ... --stdin <<'CC_SECRETS_CMD'
//               <command>
//               CC_SECRETS_CMD
//   PowerShell  & '<node>' '<secrets.js>' run --shell powershell ... --command64 <base64>
//
// PowerShell gets the command as base64 because Windows PowerShell pipes
// text to a program in the console's code page, which loses characters.
// A chat with no secrets is left exactly as it was: the hook prints nothing.

const crypto = require('node:crypto');
const path = require('node:path');
const vault = require('./lib/vault');
const { slash } = require('./secrets');
const { readInput, whereFor } = require('./session-start');

const SCRIPT = slash(path.join(__dirname, 'secrets.js'));
// Marks a command that runs CC Secrets itself (already wrapped, or a list).
const OWN = 'scripts/secrets.js';

function quote(shell, text) {
  return shell === 'powershell' ? `'${text.replace(/'/g, "''")}'` : `'${text.replace(/'/g, `'\\''`)}'`;
}

// A heredoc end marker that no line of the command equals.
function marker(command) {
  const lines = new Set(command.split(/\r?\n/));
  let word = 'CC_SECRETS_CMD';
  while (lines.has(word)) word = `CC_SECRETS_CMD_${crypto.randomBytes(4).toString('hex')}`;
  return word;
}

// The command, passed through `run` for one shell.
function wrap(shell, where, command, node = process.execPath) {
  const q = (text) => quote(shell, text);
  const call = [q(slash(node)), q(SCRIPT), 'run', '--shell', shell, '--root', q(slash(where.cwd))];
  if (where.sessionId) call.push('--session', where.sessionId);
  if (shell === 'powershell') {
    call.push('--command64', Buffer.from(command, 'utf8').toString('base64'));
    return `& ${call.join(' ')}`;
  }
  const end = marker(command);
  return `${call.join(' ')} --stdin <<'${end}'\n${command}\n${end}`;
}

function hookOutput(input, env = process.env) {
  if (!ON_WINDOWS) return null;
  try {
    const tool = input.tool_name;
    const toolInput = input.tool_input;
    if ((tool !== 'Bash' && tool !== 'PowerShell') || !toolInput || typeof toolInput.command !== 'string') return null;
    if (toolInput.command.includes(OWN)) return null;
    const where = whereFor(input, env);
    if (!vault.effective(where).length) return null;
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        updatedInput: { ...toolInput, command: wrap(tool === 'PowerShell' ? 'powershell' : 'bash', where, toolInput.command) },
      },
    };
  } catch {
    // Never stand between Claude and a command.
    return null;
  }
}

if (require.main === module) {
  const out = hookOutput(readInput());
  if (out) process.stdout.write(JSON.stringify(out));
}

module.exports = { hookOutput, wrap };
