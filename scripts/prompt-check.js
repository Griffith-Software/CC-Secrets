#!/usr/bin/env node
'use strict';
const { ON_WINDOWS } = require('./lib/where');
// UserPromptSubmit hook: before each message, checks whether the secret names
// this chat has changed since Claude was last told (a secret added or removed
// in the panel, or the chat filed under another project). If so, Claude gets
// the new list and the user a short note. If nothing changed it prints
// nothing, so a normal message costs one quick look at three small files.

const vault = require('./lib/vault');
const { commandPrefix, autoLoad } = require('./secrets');
const { readInput, whereFor } = require('./session-start');

function hookOutput(input, env = process.env) {
  if (!ON_WINDOWS) return null;
  if (!input.session_id) return null;
  try {
    const where = whereFor(input, env);
    const before = vault.readSeen(where.home, where.sessionId);
    const after = vault.capture(where);
    vault.writeSeen(where.home, where.sessionId, after);

    // No record: SessionStart didn't run (say, the plugin was turned on
    // mid-chat), so give the full context once.
    const changes = before ? vault.changes(before, after) : ['Loaded the secret names for this chat.'];
    if (!changes.length) return null;

    const forClaude = [
      'The secrets available in this chat changed since you were last told:',
      ...changes.map((line) => `- ${line}`),
      'The list below replaces any earlier list of secrets.',
      '',
      vault.contextText(where, commandPrefix(where.cwd, where.sessionId), { autoLoad: autoLoad(env) }),
    ].join('\n');
    const out = { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: forClaude } };
    if (before) out.systemMessage = ['CC Secrets updated:', ...changes.map((line) => `  ${line}`)].join('\n');
    return out;
  } catch (err) {
    return { systemMessage: `CC Secrets couldn't check the secrets: ${err.message}` };
  }
}

if (require.main === module) {
  const out = hookOutput(readInput());
  if (out) process.stdout.write(JSON.stringify(out));
}

module.exports = { hookOutput };
