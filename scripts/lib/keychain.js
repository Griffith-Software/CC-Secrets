'use strict';
// The master key: 32 random bytes that encrypt every secret value. The key
// itself is kept by Windows Data Protection (DPAPI, CurrentUser) for the
// signed-in user; the protected key is the file <home>/master.key, useless to
// another user or computer.
//
// The key goes to and from PowerShell on standard input and output, never on
// a command line.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { SecretsError } = require('./where');

function runTool(file, args, input) {
  const ran = spawnSync(file, args, { input, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (ran.error) throw new SecretsError(`Couldn't run ${path.basename(file)}: ${ran.error.message}`);
  return { code: ran.status, out: (ran.stdout || '').trim(), err: (ran.stderr || '').trim() };
}

// No double quotes inside, so the script survives being passed as one argument.
const DPAPI = (verb) =>
  [
    'Add-Type -AssemblyName System.Security;',
    '$in = [Console]::In.ReadToEnd().Trim();',
    verb === 'protect'
      ? '$bytes = [byte[]]::new($in.Length / 2); for ($i = 0; $i -lt $bytes.Length; $i++) { $bytes[$i] = [Convert]::ToByte($in.Substring($i * 2, 2), 16) };' +
        '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser))'
      : '$bytes = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($in), $null, [Security.Cryptography.DataProtectionScope]::CurrentUser);' +
        '[BitConverter]::ToString($bytes).Replace([string][char]45, [string]::Empty)',
  ].join(' ');

function powershell() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const builtIn = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(builtIn) ? builtIn : 'powershell.exe';
}

function dpapi(verb, input) {
  const ran = runTool(powershell(), ['-NoProfile', '-NonInteractive', '-Command', DPAPI(verb)], input);
  if (ran.code !== 0 || !ran.out) {
    throw new SecretsError(`Windows couldn't ${verb === 'protect' ? 'protect' : 'unlock'} the CC Secrets key. ${ran.err.split('\n')[0] || ''}`.trim());
  }
  return ran.out;
}

function keyFile(home) {
  return path.join(home, 'master.key');
}

// The key, or null when no secret has been saved yet.
function readKey(home) {
  let blob;
  try {
    blob = fs.readFileSync(keyFile(home), 'utf8').trim();
  } catch {
    return null;
  }
  const key = Buffer.from(dpapi('unprotect', blob), 'hex');
  if (key.length !== 32) throw new SecretsError("The CC Secrets key isn't the right size; the store may be damaged.");
  return key;
}

// The key, made and stored on first use.
function ensureKey(home) {
  const found = readKey(home);
  if (found) return found;
  const key = crypto.randomBytes(32);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(keyFile(home), `${dpapi('protect', key.toString('hex'))}\n`, { mode: 0o600 });
  return key;
}

module.exports = { readKey, ensureKey };
