'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { world, cli, save, hook, canKeepKey, findOnPath, PLUGIN, SESSION, SESSION_START, PROMPT_CHECK, PRE_TOOL, POST_TOOL } = require('./helpers');

const skip = !canKeepKey;
const VALUE = 'made-up-value-abc123xyz';
const sh = findOnPath('sh');

function input(w, more = {}) {
  return { session_id: SESSION, cwd: w.root, ...more };
}

test('session start gives Claude the names and the user a count', { skip }, (t) => {
  const w = world(t);
  const empty = hook(SESSION_START, w, input(w));
  assert.equal(empty.systemMessage, undefined, 'no note when there is nothing saved');
  assert.match(empty.hookSpecificOutput.additionalContext, /No secrets are saved for this chat yet\./);
  save(w, 'DEMO_API_KEY', VALUE);
  save(w, 'OTHER_TOKEN', 'made-up-other-000', 'global');
  const out = hook(SESSION_START, w, input(w));
  assert.equal(out.systemMessage, 'CC Secrets: 2 secrets available to commands (DEMO_API_KEY, OTHER_TOKEN).');
  assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(out.hookSpecificOutput.additionalContext, /- DEMO_API_KEY \(project/);
  assert.ok(!JSON.stringify(out).includes('made-up'));
});

test('session start never fails the session', (t) => {
  const w = world(t);
  assert.ok(hook(SESSION_START, w, 'not json').hookSpecificOutput);
  const bad = hook(SESSION_START, w, { session_id: '../../escape', cwd: w.root });
  assert.match(bad.systemMessage, /^CC Secrets couldn't load: /);
});

test('the check before a message is silent until the names change', { skip }, (t) => {
  const w = world(t);
  hook(SESSION_START, w, input(w));
  assert.equal(hook(PROMPT_CHECK, w, input(w)), null);
  save(w, 'DEMO_API_KEY', VALUE);
  // `set` records what Claude was told; a change from the panel doesn't.
  assert.equal(hook(PROMPT_CHECK, w, input(w)), null);
  const r = cli(w, ['set', 'PANEL_KEY', '--stdin', '--no-snapshot'], { input: 'made-up-panel-000' });
  assert.equal(r.code, 0);
  const out = hook(PROMPT_CHECK, w, input(w));
  assert.equal(out.systemMessage, 'CC Secrets updated:\n  PANEL_KEY is now available (project).');
  assert.match(out.hookSpecificOutput.additionalContext, /^The secrets available in this chat changed/);
  assert.match(out.hookSpecificOutput.additionalContext, /- PANEL_KEY \(project/);
  assert.equal(hook(PROMPT_CHECK, w, input(w)), null);
});

test('a chat that started without the plugin gets the context once', { skip }, (t) => {
  const w = world(t);
  const out = hook(PROMPT_CHECK, w, input(w));
  assert.equal(out.systemMessage, undefined);
  assert.match(out.hookSpecificOutput.additionalContext, /Loaded the secret names for this chat\./);
  assert.equal(hook(PROMPT_CHECK, w, input(w)), null);
  assert.equal(hook(PROMPT_CHECK, w, {}), null);
});

test('loading into every command: the command goes through run, with no value in it', { skip }, (t) => {
  const w = world(t);
  const call = (tool, command) => hook(PRE_TOOL, w, input(w, { tool_name: tool, tool_input: { command, description: 'd' } }));
  assert.equal(call('Bash', 'npm test'), null, 'a chat with no secrets is left alone');
  save(w, 'DEMO_API_KEY', VALUE);
  const bash = call('Bash', 'npm test').hookSpecificOutput;
  assert.equal(bash.hookEventName, 'PreToolUse');
  assert.equal(bash.updatedInput.description, 'd');
  assert.match(bash.updatedInput.command, /^'.*node(\.exe)?' '.*scripts\/secrets\.js' run --shell bash --root '.*My Project' --session 11111111-\S+ --stdin <<'CC_SECRETS_CMD'\nnpm test\nCC_SECRETS_CMD$/);
  const tricky = call('Bash', 'echo a\nCC_SECRETS_CMD\necho b').hookSpecificOutput.updatedInput.command;
  assert.match(tricky, /<<'(CC_SECRETS_CMD_[0-9a-f]{8})'\necho a\nCC_SECRETS_CMD\necho b\n\1$/, 'the end marker is not a line of the command');
  const ps = call('PowerShell', 'npm test').hookSpecificOutput.updatedInput.command;
  assert.match(ps, /^& '.*' '.*secrets\.js' run --shell powershell --root '.*' --session \S+ --command64 (\S+)$/);
  assert.equal(Buffer.from(/--command64 (\S+)$/.exec(ps)[1], 'base64').toString('utf8'), 'npm test');
  assert.ok(!bash.updatedInput.command.includes(VALUE) && !ps.includes(VALUE));
  assert.equal(call('Bash', bash.updatedInput.command), null, 'a command that already goes through CC Secrets is left alone');
  assert.equal(call('Read', 'x'), null);
});

test('the wrapped command really gets the secrets, masked, in bash', { skip: skip || !findOnPath('bash') }, (t) => {
  const w = world(t);
  save(w, 'DEMO_API_KEY', VALUE);
  const out = hook(PRE_TOOL, w, input(w, { tool_name: 'Bash', tool_input: { command: 'echo "${#DEMO_API_KEY} $DEMO_API_KEY"; exit 4' } }));
  const ran = spawnSync('bash', ['-c', out.hookSpecificOutput.updatedInput.command], { encoding: 'utf8', env: { ...process.env, ...w.env } });
  assert.equal(ran.stdout.trim(), `${VALUE.length} [DEMO_API_KEY]`);
  assert.equal(ran.status, 4);
});

test('the wrapped command really gets the secrets, masked, in PowerShell', { skip: skip || process.platform !== 'win32' }, (t) => {
  const w = world(t);
  save(w, 'DEMO_API_KEY', VALUE);
  const out = hook(PRE_TOOL, w, input(w, { tool_name: 'PowerShell', tool_input: { command: 'Write-Output "$($env:DEMO_API_KEY.Length) $env:DEMO_API_KEY café"' } }));
  const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', out.hookSpecificOutput.updatedInput.command], { encoding: 'utf8', env: { ...process.env, ...w.env } });
  assert.equal(ran.stdout.trim().split(' ').slice(0, 2).join(' '), `${VALUE.length} [DEMO_API_KEY]`);
  assert.equal(ran.status, 0);
});

test('every tool\'s output is masked, with or without the option', { skip }, (t) => {
  const w = world(t);
  save(w, 'DEMO_API_KEY', VALUE);
  const read = { type: 'text', file: { filePath: 'x/.env', content: `KEY=${VALUE}\n`, numLines: 1 } };
  const out = hook(POST_TOOL, w, input(w, { tool_name: 'Read', tool_input: { file_path: 'x/.env' }, tool_response: read }));
  assert.equal(out.hookSpecificOutput.updatedToolOutput.file.content, 'KEY=[DEMO_API_KEY]\n');
  assert.equal(out.hookSpecificOutput.updatedToolOutput.file.numLines, 1, 'the shape is kept');
});

test('loading into every command: values in output are masked', { skip }, (t) => {
  const w = world(t);
  save(w, 'DEMO_API_KEY', VALUE);
  const response = { stdout: `token ${VALUE}\n`, stderr: '', interrupted: false };
  const out = hook(POST_TOOL, w, input(w, { tool_name: 'Bash', tool_input: { command: 'x' }, tool_response: response }));
  assert.deepEqual(out.hookSpecificOutput, {
    hookEventName: 'PostToolUse',
    updatedToolOutput: { stdout: 'token [DEMO_API_KEY]\n', stderr: '', interrupted: false },
  });
  const clean = { stdout: 'nothing here\n', stderr: '', interrupted: false };
  assert.equal(hook(POST_TOOL, w, input(w, { tool_name: 'Bash', tool_response: clean })), null);
});

test('the per-command hooks stay off until the option is switched on', { skip: !sh }, (t) => {
  const w = world(t);
  const launcher = path.join(PLUGIN, 'scripts', 'run-node.sh');
  const run = (option) =>
    spawnSync(sh, [launcher, '--quiet', '--if-option', 'AUTO_LOAD', path.join(PLUGIN, 'tests', 'fixtures', 'says-ran.js')], {
      encoding: 'utf8',
      env: { ...process.env, ...w.env, CLAUDE_PLUGIN_OPTION_AUTO_LOAD: option, CLAUDE_PLUGIN_OPTION_NODE_PATH: process.execPath },
    });
  assert.equal(run('').stdout, '');
  assert.equal(run('false').stdout, '');
  assert.equal(run('true').stdout.trim(), 'ran');
  assert.equal(run('').status, 0);
});

test('without Node, the launcher tells the user once and never fails', { skip: !sh }, (t) => {
  const w = world(t);
  const launcher = path.join(PLUGIN, 'scripts', 'run-node.sh');
  const env = { ...process.env, ...w.env, CLAUDE_PLUGIN_OPTION_NODE_PATH: path.join(w.base, 'missing') };
  const loud = spawnSync(sh, [launcher, 'x.js'], { encoding: 'utf8', env });
  assert.equal(loud.status, 0);
  assert.match(JSON.parse(loud.stdout).systemMessage, /^CC Secrets: the plugin's Node\.js path doesn't point to node/);
  assert.equal(spawnSync(sh, [launcher, '--quiet', 'x.js'], { encoding: 'utf8', env }).stdout, '');
});
