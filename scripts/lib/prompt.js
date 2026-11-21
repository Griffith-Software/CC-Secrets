'use strict';
// The two CC Secrets windows, both Windows Forms windows run by Windows
// PowerShell:
//
//   ask   scripts/prompt.ps1, where the person types a secret's value with the
//         characters hidden and can change where it is saved
//   show  scripts/show.ps1, which shows one value to copy or write down
//
// A value travels on standard input and output only; it is never printed.
//
// ask({ name, scopes: [{ scope, label }], selected }) resolves to
// { scope, value }, or null when the person cancelled.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { SecretsError } = require('./where');

// Long enough to go and copy a key from a website, and just under the ten
// minutes the panel and Claude's own commands may wait.
const TIMEOUT_MS = 9.5 * 60 * 1000;

function powershell() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const builtIn = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(builtIn) ? builtIn : 'powershell.exe';
}

// Runs one of the window scripts with the request on standard input.
function window(script, request, extraArgs = []) {
  const ran = spawnSync(
    powershell(),
    ['-NoProfile', ...extraArgs, '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', script)],
    { input: Buffer.from(JSON.stringify(request), 'utf8').toString('base64'), encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
  );
  if (ran.error && ran.error.code === 'ETIMEDOUT') return { timedOut: true, out: '' };
  if (ran.error || ran.status !== 0) {
    const reason = ran.error ? ran.error.message : (ran.stderr || '').trim().split('\n')[0] || '';
    throw new SecretsError(`Couldn't open the CC Secrets window. ${reason}`.trim());
  }
  return { timedOut: false, out: (ran.stdout || '').trim() };
}

function ask(request) {
  const ran = window('prompt.ps1', request);
  if (ran.timedOut || !ran.out) return null;
  const answer = JSON.parse(Buffer.from(ran.out, 'base64').toString('utf8'));
  return { scope: answer.scope, value: answer.value };
}

// show({ name, label, value })
function show(request) {
  window('show.ps1', request, ['-STA']);
}

module.exports = { ask, show };
