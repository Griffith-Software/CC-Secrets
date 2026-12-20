'use strict';
// Checks the plugin's own files: manifests, hook wiring and the /secrets skill.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN } = require('./helpers');

const readText = (rel) => fs.readFileSync(path.join(PLUGIN, rel), 'utf8');
const readJson = (rel) => JSON.parse(readText(rel));

test('plugin.json names the plugin and declares its two options', () => {
  const manifest = readJson('.claude-plugin/plugin.json');
  assert.equal(manifest.name, 'cc-secrets');
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.license, 'SEE LICENSE IN LICENSE');
  assert.equal(manifest.userConfig.node_path.type, 'string');
  assert.equal(manifest.userConfig.auto_load.type, 'boolean');
  assert.equal(manifest.userConfig.auto_load.default, false);
  // userConfig options are strict: an unknown key stops the plugin loading.
  const allowed = ['type', 'title', 'description', 'required', 'default', 'options', 'multiple', 'sensitive', 'min', 'max'];
  for (const option of Object.values(manifest.userConfig)) {
    for (const key of Object.keys(option)) assert.ok(allowed.includes(key), key);
  }
});

test('the directory listing fields are in plugin.json only, and the icon is there', () => {
  const manifest = readJson('.claude-plugin/plugin.json');
  assert.ok(fs.existsSync(path.join(PLUGIN, manifest.icon)));
  const links = ['homepage', 'repository', 'documentationUrl', 'supportUrl', 'privacyPolicyUrl', 'termsOfServiceUrl'];
  for (const key of links) assert.match(manifest[key], /^https:\/\//, key);
  const entry = readJson('.claude-plugin/marketplace.json').plugins[0];
  for (const key of ['icon', ...links]) assert.equal(entry[key], undefined, key);
});

test('marketplace.json points at this folder with the same version', () => {
  const market = readJson('.claude-plugin/marketplace.json');
  const entry = market.plugins.find((p) => p.name === 'cc-secrets');
  assert.equal(entry.source, './');
  assert.equal(entry.version, readJson('.claude-plugin/plugin.json').version);
  assert.equal(readJson('package.json').version, entry.version);
});

test('the panel module and its state contract are wired up', () => {
  assert.deepEqual(readJson('hooks/hooks.json').modules, ['./panel.tsx']);
  assert.equal(readJson('.claude-plugin/plugin.json').types, './types/index.d.ts');
  assert.match(readText('types/index.d.ts'), /'cc-secrets': \{/);
  const panel = readText('hooks/panel.tsx');
  assert.match(panel, /'--no-snapshot'/, 'panel changes still reach Claude at the next message');
  assert.match(panel, /'cc-secrets:secrets'/, '/secrets on its own opens the panel');
  assert.doesNotMatch(panel, /command.register/, 'the /secrets skill owns the name');
  assert.doesNotMatch(panel, /'env'|\benvLines\b/, 'the panel never asks for values');
});

test('hooks go through the Node launcher; masking is always on, loading waits for the option', () => {
  const { hooks } = readJson('hooks/hooks.json');
  assert.deepEqual(Object.keys(hooks), ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse']);
  const scripts = {};
  for (const [event, groups] of Object.entries(hooks)) {
    assert.equal(groups.length, 1);
    const { command } = groups[0].hooks[0];
    scripts[event] = [...command.matchAll(/"\$\{CLAUDE_PLUGIN_ROOT\}\/([^"]+)"/g)].map((m) => m[1]);
    for (const rel of scripts[event]) assert.ok(fs.existsSync(path.join(PLUGIN, rel)), rel);
  }
  assert.deepEqual(scripts.SessionStart, ['scripts/run-node.sh', 'scripts/session-start.js']);
  assert.deepEqual(scripts.UserPromptSubmit, ['scripts/run-node.sh', 'scripts/prompt-check.js']);
  assert.deepEqual(scripts.PreToolUse, ['scripts/run-node.sh', 'scripts/pre-tool.js']);
  assert.deepEqual(scripts.PostToolUse, ['scripts/run-node.sh', 'scripts/post-tool.js']);
  assert.equal(hooks.PreToolUse[0].matcher, 'Bash|PowerShell');
  assert.match(hooks.PreToolUse[0].hooks[0].command, /run-node\.sh" --quiet --if-option AUTO_LOAD /);
  assert.equal(hooks.PostToolUse[0].matcher, '*');
  assert.match(hooks.PostToolUse[0].hooks[0].command, /run-node\.sh" --quiet "/);
  assert.equal(hooks.SessionStart[0].matcher, undefined);
});

test('on any system but Windows it says so and does nothing', () => {
  const scripts = path.join(PLUGIN, 'scripts').replace(/\\/g, '/');
  const code = [
    "Object.defineProperty(process, 'platform', { value: 'linux' });",
    `const start = require('${scripts}/session-start.js');`,
    `const hooks = ['prompt-check', 'pre-tool', 'post-tool'].map((n) => require('${scripts}/' + n + '.js'));`,
    `const secrets = require('${scripts}/secrets.js');`,
    "const input = { session_id: '11111111-2222-3333-4444-555555555555', cwd: '.', tool_name: 'Bash', tool_input: { command: 'x' }, tool_response: { stdout: 'x' } };",
    'let error = null;',
    "try { secrets.run(['list']); } catch (err) { error = err.message; }",
    'console.log(JSON.stringify({ start: start.hookOutput(input), hooks: hooks.map((h) => h.hookOutput(input)), error }));',
  ].join('\n');
  const ran = require('node:child_process').spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });
  assert.equal(ran.status, 0, ran.stderr);
  const out = JSON.parse(ran.stdout);
  assert.deepEqual(out.start, { systemMessage: 'CC Secrets works on Windows only. It is switched off on this computer.' });
  assert.deepEqual(out.hooks, [null, null, null]);
  assert.equal(out.error, 'CC Secrets works on Windows only.');
});

test('shell scripts use LF line endings, and the window scripts are plain ASCII', () => {
  assert.ok(!readText('scripts/run-node.sh').includes('\r'));
  // Windows PowerShell reads a script without a byte-order mark in the
  // system code page, so anything outside ASCII could change meaning.
  for (const rel of ['scripts/prompt.ps1', 'scripts/show.ps1']) {
    assert.ok(/^[\x00-\x7F]*$/.test(readText(rel)), rel);
  }
});

test('the secrets skill is named /secrets and carries its rules', () => {
  const skill = readText('skills/secrets/SKILL.md').replace(/\r\n/g, '\n');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skill);
  assert.ok(front, 'has front matter');
  assert.match(front[1], /^name: secrets$/m);
  const description = /^description: (.*)$/m.exec(front[1])[1];
  assert.ok(description.length < 1024);
  for (const phrase of ['API key', 'ask for a password', 'generate']) assert.ok(description.includes(phrase), phrase);
  for (const needle of ['${CLAUDE_SESSION_ID}', '${CLAUDE_PLUGIN_ROOT}', '$ARGUMENTS', 'Never print', 'run --shell bash', '--input NAME', '-storepass:env']) {
    assert.ok(skill.includes(needle), needle);
  }
});

test('README, LICENSE, NOTICE and CHANGELOG are present', () => {
  const license = readText('LICENSE');
  assert.match(license, /^"Commons Clause" License Condition v1\.0/);
  assert.match(license, /^Software: CC Secrets$/m);
  assert.match(license, /Apache License\s+Version 2\.0/);
  assert.match(readText('NOTICE'), /^CC Secrets\n/);
  assert.match(readText('README.md'), /\/secrets/);
  const version = readJson('.claude-plugin/plugin.json').version;
  assert.match(readText('CHANGELOG.md'), new RegExp(`## ${version.replace(/\./g, '\\.')}`));
});
