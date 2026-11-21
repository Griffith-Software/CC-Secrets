'use strict';
// Runs one command with the chat's secrets set as environment variables, and
// masks any value that shows up in what the command prints: [NAME] in its
// place. The values exist only in the command's own process tree; the output
// is masked whether the command succeeds or fails.
//
//   run({ shell, command, values, input }) -> Promise<exit code>
//
// `input` is text for the command's standard input (a password a program
// reads there); without it the command has no standard input.

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { masker } = require('./mask');
const { SecretsError } = require('./where');

function windowsPowerShell() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const builtIn = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(builtIn) ? builtIn : 'powershell.exe';
}

// The program and arguments that run `command` in a shell.
function shellCall(shell, command) {
  if (shell === 'powershell') {
    // Encoded, so quotes and dollar signs arrive exactly as written. UTF-8
    // output keeps every character. The exit code follows the last
    // statement, as in a script: 0 when it worked, else the program's own
    // code (1 for a failed cmdlet). An earlier program's code doesn't count.
    const script = [
      "$ProgressPreference = 'SilentlyContinue'",
      '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
      '$global:LASTEXITCODE = $null',
      command,
      '$ccSecretsOk = $?',
      'if ($ccSecretsOk) { exit 0 }',
      'if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
      'exit 1',
    ].join('\n');
    return { file: windowsPowerShell(), args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')] };
  }
  if (shell === 'bash') return { file: 'bash', args: ['-c', command] };
  throw new SecretsError(`Unknown shell "${shell}". Use bash or powershell.`);
}

function run({ shell = 'powershell', command, values, input = null, env = process.env, stdout = process.stdout, stderr = process.stderr }) {
  if (!command || !command.trim()) throw new SecretsError('Which command? Example: run --shell bash -- npm run deploy');
  const { file, args } = shellCall(shell, command);
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      env: { ...env, ...values },
      stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.on('error', (err) => {
      reject(new SecretsError(err.code === 'ENOENT' ? `${file} wasn't found, so the command couldn't run.` : `The command couldn't start: ${err.message}`));
    });
    if (input !== null) {
      child.stdin.on('error', () => {}); // the program may not read it
      child.stdin.end(input);
    }
    const pipe = (from, to) => {
      const decoder = new StringDecoder('utf8');
      const mask = masker(values);
      from.on('data', (chunk) => to.write(mask.push(decoder.write(chunk))));
      from.on('end', () => to.write(mask.push(decoder.end()) + mask.end()));
    };
    pipe(child.stdout, stdout);
    pipe(child.stderr, stderr);
    child.on('close', (code, signal) => resolve(code === null ? (signal ? 1 : 0) : code));
  });
}

module.exports = { run };
