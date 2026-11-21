#!/usr/bin/env node
'use strict';
// SessionStart hook: tells Claude which secret names this chat has (never the
// values) and how to ask for more, and shows the user a one-line count. Runs
// at startup, resume, /clear and after compaction.
//
// Never fails the session: any problem is reported to the user instead.

const fs = require('node:fs');
const { resolve, ON_WINDOWS, WINDOWS_ONLY } = require('./lib/where');
const vault = require('./lib/vault');
const { commandPrefix, autoLoad } = require('./secrets');

function readInput() {
  try {
    const raw = fs.readFileSync(0, 'utf8');
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

// The chat a hook was raised for.
function whereFor(input, env) {
  return resolve({
    sessionId: input.session_id || null,
    cwd: env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd(),
    sessionTitle: input.session_title,
    transcriptPath: input.transcript_path,
    env,
  });
}

function hookOutput(input, env = process.env) {
  if (!ON_WINDOWS) return { systemMessage: `${WINDOWS_ONLY} It is switched off on this computer.` };
  try {
    const where = whereFor(input, env);
    if (where.sessionId) {
      vault.writeSeen(where.home, where.sessionId, vault.capture(where));
      vault.pruneSeen(where.home);
    }
    const out = {
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: vault.contextText(where, commandPrefix(where.cwd, where.sessionId), { autoLoad: autoLoad(env) }),
      },
    };
    const summary = vault.summaryText(where);
    if (summary) out.systemMessage = summary;
    return out;
  } catch (err) {
    return { systemMessage: `CC Secrets couldn't load: ${err.message}` };
  }
}

if (require.main === module) {
  process.stdout.write(JSON.stringify(hookOutput(readInput())));
}

module.exports = { readInput, whereFor, hookOutput };
