'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const secrets = require('../scripts/secrets');
const { world, cli, save, canKeepKey, findOnPath, SESSION } = require('./helpers');

const skip = !canKeepKey;
const VALUE = 'made-up-value-abc123xyz';
const hasBash = Boolean(findOnPath('bash'));
const hasPowerShell = process.platform === 'win32';

test('list shows names by scope and never a value', { skip }, (t) => {
  const w = world(t);
  save(w, 'DEMO_API_KEY', VALUE);
  save(w, 'DEMO_API_KEY', 'made-up-global-000', 'global');
  const r = cli(w, ['list']);
  assert.equal(r.code, 0);
  assert.match(r.out, /this chat:\n {2}\(none\)\nproject "My Project" \(folder\):\n {2}DEMO_API_KEY\nglobal:\n {2}DEMO_API_KEY {2}\(not in use/);
  assert.ok(!r.out.includes('made-up'));
  const data = JSON.parse(cli(w, ['list', '--json']).out);
  assert.deepEqual(data.levels.map((l) => l.secrets.map((s) => s.name)), [[], ['DEMO_API_KEY'], ['DEMO_API_KEY']]);
  assert.equal(data.watch.length, 3);
  assert.ok(!JSON.stringify(data).includes('made-up'));
});

test('set needs --stdin, and errors are one plain line', { skip }, (t) => {
  const w = world(t);
  const r = cli(w, ['set', 'DEMO_API_KEY']);
  assert.equal(r.code, 1);
  assert.match(r.err, /^Error: set reads the value from standard input/);
  assert.match(cli(w, ['remove', 'NOPE']).err, /^Error: There's no secret named NOPE/);
  assert.match(cli(w, ['frobnicate']).err, /^Error: Unknown command "frobnicate"/);
  assert.match(cli(w, ['list', '--wat']).err, /^Error: Unknown option --wat/);
  assert.match(cli(w, ['set', 'CHAT_ONE', '--stdin', '--scope', 'chat'], { input: VALUE, session: null }).err, /need the chat's session ID/);
});

test('request saves what the window returns, where the window says', { skip }, (t) => {
  const w = world(t);
  const env = { ...process.env, ...w.env };
  const asked = [];
  const ask = (request) => {
    asked.push(request);
    return { scope: 'global', value: VALUE };
  };
  const out = secrets.run(['--root', w.root, '--session', SESSION, 'request', 'DEMO_API_KEY', '--scope', 'chat'], env, { ask });
  assert.equal(out, 'Saved DEMO_API_KEY in global.');
  assert.ok(!out.includes(VALUE));
  assert.equal(asked[0].name, 'DEMO_API_KEY');
  assert.equal(asked[0].selected, 'chat');
  assert.deepEqual(asked[0].scopes, [
    { scope: 'chat', label: 'This Chat' },
    { scope: 'project', label: 'Project: My Project' },
    { scope: 'global', label: 'Global (Every Chat)' },
  ]);
  const cancelled = secrets.run(['--root', w.root, 'request', 'OTHER_KEY'], env, { ask: () => null });
  assert.equal(cancelled, 'No value was entered for OTHER_KEY, so nothing was saved.');
  assert.throws(() => secrets.run(['--root', w.root, 'request', 'bad name'], env, { ask }), /can't be a secret name/);
});

test('show hands the value to the window and prints none of it', { skip }, (t) => {
  const w = world(t);
  save(w, 'DEMO_API_KEY', VALUE);
  const shown = [];
  const out = secrets.run(['--root', w.root, 'show', 'DEMO_API_KEY'], { ...process.env, ...w.env }, { show: (r) => shown.push(r) });
  assert.equal(out, 'Showed DEMO_API_KEY to the user in a window. Its value was not printed.');
  assert.equal(shown[0].value, VALUE);
});

test('generate, move, remove and import report names only', { skip }, (t) => {
  const w = world(t);
  assert.match(cli(w, ['generate', 'DEMO_PASSWORD', '--length', '16']).out, /^Made a new 16-character password/);
  assert.match(cli(w, ['generate', 'DEMO_PASSWORD']).err, /already saved/);
  assert.match(cli(w, ['move', 'DEMO_PASSWORD', 'to', 'global']).out, /^Moved DEMO_PASSWORD from project "My Project" \(folder\) to global\.$/);
  assert.match(cli(w, ['remove', 'DEMO_PASSWORD']).out, /^Removed DEMO_PASSWORD from global\.$/);
  fs.writeFileSync(path.join(w.root, '.env'), `FIRST_KEY=${VALUE}\nSECOND_KEY="another made-up value"\nPATH=nope\n`);
  const r = cli(w, ['import', '.env', '--scope', 'chat']);
  assert.equal(r.out, ['Saved FIRST_KEY in this chat.', 'Saved SECOND_KEY in this chat.', "Skipped PATH: PATH is a name the system uses itself, so it can't be a secret name."].join('\n'));
  assert.ok(!r.out.includes('made-up'));
});

test('no command prints the values', { skip }, (t) => {
  const w = world(t);
  save(w, 'DEMO_API_KEY', VALUE);
  for (const command of ['env', 'export', 'values', 'dump']) {
    const r = cli(w, [command, '--shell', 'bash']);
    assert.equal(r.code, 1, command);
    assert.ok(!r.out.includes(VALUE) && !r.err.includes(VALUE), command);
  }
});

test('run gives a bash command the secrets and masks its output, failing or not', { skip: skip || !hasBash }, (t) => {
  const w = world(t);
  save(w, 'DEMO_API_KEY', VALUE);
  const ok = cli(w, ['run', '--shell', 'bash', '--stdin'], { input: 'echo "len=${#DEMO_API_KEY} key=$DEMO_API_KEY"\n' });
  assert.equal(ok.code, 0);
  assert.equal(ok.out, `len=${VALUE.length} key=[DEMO_API_KEY]`);
  const failed = cli(w, ['run', '--shell', 'bash', '--stdin'], { input: 'echo "out $DEMO_API_KEY"; echo "err $DEMO_API_KEY" >&2; exit 7\n' });
  assert.equal(failed.code, 7);
  assert.equal(failed.out, 'out [DEMO_API_KEY]');
  assert.equal(failed.err, 'err [DEMO_API_KEY]');
  assert.equal(cli(w, ['run', '--shell', 'bash', '--', 'echo', 'plain', 'words']).out, 'plain words');
});

test('run can hand a password to a program that reads it', { skip: skip || !hasBash }, (t) => {
  const w = world(t);
  save(w, 'DEMO_PASSWORD', VALUE);
  save(w, 'DEMO_SECOND', 'second-made-up-000');
  const r = cli(w, ['run', '--shell', 'bash', '--input', 'DEMO_PASSWORD,DEMO_SECOND', '--', 'read -r a; read -r b; echo "${#a} ${#b} $a"']);
  assert.equal(r.out, `${VALUE.length} 18 [DEMO_PASSWORD]`);
  assert.match(cli(w, ['run', '--shell', 'bash', '--input', 'MISSING', '--', 'true']).err, /no secret named MISSING/);
});

test('run works through PowerShell too', { skip: skip || !hasPowerShell }, (t) => {
  const w = world(t);
  save(w, 'DEMO_API_KEY', VALUE);
  const r = cli(w, ['run', '--shell', 'powershell', '--stdin'], { input: 'Write-Output "len=$($env:DEMO_API_KEY.Length) key=$env:DEMO_API_KEY"\n' });
  assert.equal(r.code, 0);
  assert.equal(r.out, `len=${VALUE.length} key=[DEMO_API_KEY]`);
  // A PowerShell pipe starts the text with a byte order mark.
  const bom = cli(w, ['run', '--shell', 'powershell', '--stdin'], { input: `${String.fromCharCode(0xfeff)}Write-Output ok\n` });
  assert.equal(bom.out, 'ok');
  assert.equal(bom.code, 0);
  const b64 = Buffer.from('Write-Output "from base64 $env:DEMO_API_KEY"').toString('base64');
  assert.equal(cli(w, ['run', '--shell', 'powershell', '--command64', b64]).out, 'from base64 [DEMO_API_KEY]');
});

test('PowerShell exit codes follow the last statement', { skip: skip || !hasPowerShell }, (t) => {
  const w = world(t);
  const code = (command) => cli(w, ['run', '--shell', 'powershell', '--stdin'], { input: command }).code;
  assert.equal(code('cmd /c exit 3; Write-Output ok'), 0, 'an earlier failure is not the result');
  assert.equal(code('Write-Output ok; cmd /c exit 3'), 3);
  assert.equal(code('Get-Item C:\\no-such-cc-secrets-file -ErrorAction SilentlyContinue; $false | Where-Object { $_ }; Get-Item C:\\no-such-cc-secrets-file'), 1);
  assert.equal(code('exit 5'), 5);
});

test('a value in PowerShell error output is masked too', { skip: skip || !hasPowerShell }, (t) => {
  const w = world(t);
  save(w, 'DEMO_PW', 'made-up&value<99');
  const r = cli(w, ['run', '--shell', 'powershell', '--stdin'], { input: 'Write-Error "bad $env:DEMO_PW"\n' });
  assert.notEqual(r.code, 0);
  const all = r.out + r.err;
  assert.ok(!all.includes('value<99') && !all.includes('value&lt;99'), all);
});

test('run without a command, or with an unknown shell, says so', { skip }, (t) => {
  const w = world(t);
  assert.match(cli(w, ['run']).err, /^Error: Which command\?/);
  assert.match(cli(w, ['run', '--shell', 'fish', '--', 'true']).err, /^Error: Unknown shell "fish"/);
});

test('context tells Claude the names, the command line and the rules, never a value', { skip }, (t) => {
  const w = world(t);
  save(w, 'DEMO_API_KEY', VALUE);
  const text = cli(w, ['context']).out;
  assert.match(text, /^# CC Secrets/);
  assert.match(text, /- DEMO_API_KEY \(project "My Project" \(folder\)\)/);
  assert.match(text, /secrets\.js" --root ".*My Project" --session 11111111/);
  assert.match(text, /Pass a command that needs them through `run`/);
  assert.ok(!text.includes(VALUE));
  const auto = cli(w, ['context'], { env: { CLAUDE_PLUGIN_OPTION_AUTO_LOAD: 'true' } }).out;
  assert.match(auto, /set as environment variables in every Bash and PowerShell command/);
});
