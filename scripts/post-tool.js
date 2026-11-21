#!/usr/bin/env node
'use strict';
const { ON_WINDOWS } = require('./lib/where');
// PostToolUse hook for every tool: if what a tool returns holds a secret's
// value (a command's output, or a file a command wrote a value into and
// Claude then reads), Claude is shown [NAME] in its place. Always on. A chat
// with no secrets, or output without a value, is left alone: the hook prints
// nothing.

const vault = require('./lib/vault');
const { maskDeep } = require('./lib/mask');
const { readInput, whereFor } = require('./session-start');

function hookOutput(input, env = process.env) {
  if (!ON_WINDOWS) return null;
  try {
    if (input.tool_response === undefined || input.tool_response === null) return null;
    const where = whereFor(input, env);
    if (!vault.effective(where).length) return null;
    const { value, changed } = maskDeep(input.tool_response, vault.values(where).values);
    if (!changed) return null;
    return { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: value } };
  } catch {
    return null;
  }
}

if (require.main === module) {
  const out = hookOutput(readInput());
  if (out) process.stdout.write(JSON.stringify(out));
}

module.exports = { hookOutput };
