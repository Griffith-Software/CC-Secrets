'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vault = require('../scripts/lib/vault');
const { world, desktopChat, where, canKeepKey, allText, SESSION } = require('./helpers');

const skip = !canKeepKey;

test('a saved value is encrypted on disk and comes back whole', { skip }, (t) => {
  const w = world(t);
  const at = where(w);
  const value = 'made-up-value-0123456789 with "quotes", $dollar and é';
  assert.match(vault.setSecret(at, 'project', 'DEMO_API_KEY', value), /^Saved DEMO_API_KEY in project "My Project"/);
  assert.deepEqual({ ...vault.values(where(w)).values }, { DEMO_API_KEY: value });
  const stored = allText(w.home);
  assert.ok(stored.includes('DEMO_API_KEY'), 'the name is readable');
  assert.ok(!stored.includes('made-up-value'), 'the value is not');
  assert.ok(!fs.existsSync(path.join(w.root, '.claude')), 'nothing is written in the project folder');
});

test('the most specific scope wins: chat, then project, then global', { skip }, (t) => {
  const w = world(t);
  const at = where(w);
  vault.setSecret(at, 'global', 'DEMO_TOKEN', 'global-value-000');
  vault.setSecret(at, 'global', 'ONLY_GLOBAL', 'only-global-000');
  vault.setSecret(at, 'project', 'DEMO_TOKEN', 'project-value-000');
  assert.equal(vault.values(at).values.DEMO_TOKEN, 'project-value-000');
  vault.setSecret(at, 'chat', 'DEMO_TOKEN', 'chat-value-000');
  assert.deepEqual({ ...vault.values(at).values }, { DEMO_TOKEN: 'chat-value-000', ONLY_GLOBAL: 'only-global-000' });
  assert.deepEqual(vault.capture(at), { DEMO_TOKEN: 'chat', ONLY_GLOBAL: 'global' });
  const levels = vault.overview(at);
  assert.deepEqual(levels.map((l) => l.scope), ['chat', 'project', 'global']);
  assert.equal(levels[1].secrets[0].shadowed, true);
  assert.equal(levels[2].secrets.find((s) => s.name === 'ONLY_GLOBAL').shadowed, false);
});

test('another chat sees project and global secrets, not this chat\'s', { skip }, (t) => {
  const w = world(t);
  const at = where(w);
  vault.setSecret(at, 'chat', 'CHAT_ONLY', 'chat-only-000');
  vault.setSecret(at, 'project', 'SHARED', 'shared-000000');
  const other = where(w, { sessionId: '99999999-2222-3333-4444-555555555555' });
  assert.deepEqual(Object.keys(vault.values(other).values), ['SHARED']);
  const elsewhere = where(w, { cwd: w.base });
  assert.deepEqual({ ...vault.values(elsewhere).values }, { CHAT_ONLY: 'chat-only-000' });
});

test('a sidebar group is the project, and its secrets follow a renamed group', { skip }, (t) => {
  const w = world(t);
  desktopChat(w, { title: 'Billing work', group: 'cg-apps' });
  const at = where(w);
  assert.equal(at.project.kind, 'group');
  vault.setSecret(at, 'project', 'GROUP_KEY', 'group-value-000');
  desktopChat(w, { title: 'Billing work', group: 'cg-apps', groups: [{ id: 'cg-apps', name: 'Programs' }] });
  const renamed = where(w);
  assert.equal(renamed.project.name, 'Programs');
  assert.deepEqual({ ...vault.values(renamed).values }, { GROUP_KEY: 'group-value-000' });
  desktopChat(w, { title: 'Billing work', group: null });
  assert.deepEqual({ ...vault.values(where(w)).values }, {});
});

test('names are checked', (t) => {
  const w = world(t);
  const at = where(w);
  for (const bad of ['', 'has space', '1LEADING', 'dash-ed', 'PATH', 'path', 'CLAUDE_CODE_X', 'CC_SECRETS_HOME']) {
    assert.throws(() => vault.setSecret(at, 'project', bad, 'some-value'), /can't be a secret name/, bad);
  }
  assert.throws(() => vault.setSecret(at, 'project', 'EMPTY_ONE', ''), /empty/);
  assert.throws(() => vault.parseScope('nowhere'), /Unknown scope/);
  assert.equal(vault.parseScope('This-Chat'), 'chat');
});

test('remove and move name the scope when it matters', { skip }, (t) => {
  const w = world(t);
  const at = where(w);
  vault.setSecret(at, 'project', 'TWICE', 'project-copy-00');
  vault.setSecret(at, 'global', 'TWICE', 'global-copy-000');
  assert.throws(() => vault.removeSecret(at, 'TWICE'), /saved in project and global/);
  assert.match(vault.removeSecret(at, 'TWICE', 'project'), /^Removed TWICE from project/);
  assert.equal(vault.values(at).values.TWICE, 'global-copy-000');
  assert.match(vault.moveSecret(at, 'TWICE', 'chat'), /^Moved TWICE from global to this chat\.$/);
  assert.deepEqual(vault.capture(at), { TWICE: 'chat' });
  assert.equal(vault.values(at).values.TWICE, 'global-copy-000');
  assert.throws(() => vault.moveSecret(at, 'TWICE', 'chat'), /already in this chat/);
  assert.throws(() => vault.removeSecret(at, 'MISSING'), /no secret named MISSING/);
  vault.removeSecret(at, 'TWICE');
  assert.ok(!fs.existsSync(path.join(w.home, 'chats', `${SESSION}.json`)), 'an empty scope leaves no file');
});

test('generate makes a password nobody sees and never replaces one', { skip }, (t) => {
  const w = world(t);
  const at = where(w);
  const said = vault.generateSecret(at, 'project', 'DEMO_KEYSTORE_PASSWORD', 24);
  assert.match(said, /^Made a new 24-character password and saved it as DEMO_KEYSTORE_PASSWORD/);
  const value = vault.values(at).values.DEMO_KEYSTORE_PASSWORD;
  assert.match(value, /^[A-Za-z0-9]{24}$/);
  assert.ok(!said.includes(value));
  assert.throws(() => vault.generateSecret(at, 'project', 'DEMO_KEYSTORE_PASSWORD'), /already saved/);
  assert.equal(vault.values(at).values.DEMO_KEYSTORE_PASSWORD, value);
  assert.throws(() => vault.generateSecret(at, 'project', 'TOO_SHORT', 4), /12 to 128/);
  assert.deepEqual(vault.reveal(at, 'DEMO_KEYSTORE_PASSWORD'), { name: 'DEMO_KEYSTORE_PASSWORD', label: at.scopes[1].label, value });
});

test('a .env file is read line by line', () => {
  const { pairs, skipped } = vault.parseEnvText(
    ['# comment', '', 'PLAIN=abc123', 'export QUOTED="two words"', "SINGLE='it stays $raw'", 'TRAILING=value # note', 'not a pair', 'ESCAPED="line\\nbreak"'].join('\r\n'),
  );
  assert.deepEqual(pairs, [
    { name: 'PLAIN', value: 'abc123' },
    { name: 'QUOTED', value: 'two words' },
    { name: 'SINGLE', value: 'it stays $raw' },
    { name: 'TRAILING', value: 'value' },
    { name: 'ESCAPED', value: 'line\nbreak' },
  ]);
  assert.deepEqual(skipped, ['line 7']);
});

test('a value from another computer is reported, not guessed at', { skip }, (t) => {
  const w = world(t);
  const at = where(w);
  vault.setSecret(at, 'global', 'DEMO_ONE', 'first-value-000');
  const file = path.join(w.home, 'global.json');
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  doc.secrets.DEMO_TWO = { value: doc.secrets.DEMO_ONE.value, updated: null }; // sealed under another name
  fs.writeFileSync(file, JSON.stringify(doc));
  const got = vault.values(at);
  assert.deepEqual({ ...got.values }, { DEMO_ONE: 'first-value-000' });
  assert.match(got.problems[0], /DEMO_TWO can't be read/);
});

test('changes between two looks are put in words', () => {
  assert.deepEqual(vault.changes({ A: 'global', B: 'project', C: 'chat' }, { A: 'global', B: 'chat', D: 'project' }), [
    'B now comes from chat (was project).',
    'D is now available (project).',
    'C is no longer available.',
  ]);
});

test('names an object already has (constructor, toString) are only secrets once saved', { skip }, (t) => {
  const w = world(t);
  const at = where(w);
  assert.throws(() => vault.setSecret(at, 'global', '__proto__', 'made-up-proto-000'), /system uses itself/);
  assert.throws(() => vault.removeSecret(at, 'constructor'), /no secret named constructor/);
  assert.match(vault.generateSecret(at, 'global', 'toString'), /^Made a new 32-character password and saved it as toString/);
  assert.equal(vault.setSecret(at, 'global', 'constructor', 'made-up-ctor-000'), 'Saved constructor in global.');
  assert.deepEqual(Object.keys(vault.values(at).values).sort(), ['constructor', 'toString']);
  assert.deepEqual(vault.changes({}, vault.capture(at)), ['constructor is now available (global).', 'toString is now available (global).']);
});

test('a byte order mark from a PowerShell pipe is not saved in the value', { skip }, (t) => {
  const w = world(t);
  const at = where(w);
  vault.setSecret(at, 'global', 'DEMO_BOM', '\uFEFFmade-up-bom-000\r\n');
  assert.equal(vault.values(at).values.DEMO_BOM, 'made-up-bom-000');
});

test('with the key gone, no new key is made over saved values', { skip }, (t) => {
  const w = world(t);
  const at = where(w);
  vault.setSecret(at, 'project', 'DEMO_ONE', 'made-up-one-000');
  const keyFile = path.join(w.home, 'master.key');
  if (!fs.existsSync(keyFile)) return t.skip('the key is not a file on this system');
  fs.rmSync(keyFile);
  assert.throws(() => vault.setSecret(at, 'global', 'DEMO_TWO', 'made-up-two-000'), /key is missing.*Restore master\.key/);
  assert.ok(!fs.existsSync(keyFile), 'no key was made');
  assert.match(vault.values(at).problems[0], /key is missing/);
  vault.removeSecret(at, 'DEMO_ONE');
  assert.equal(vault.setSecret(at, 'global', 'DEMO_TWO', 'made-up-two-000'), 'Saved DEMO_TWO in global.');
});

test('saves made at the same moment all keep their secret', { skip }, async (t) => {
  const w = world(t);
  const { spawn } = require('node:child_process');
  const { CLI } = require('./helpers');
  // The first save makes the key; then six processes save into one scope at once.
  vault.setSecret(where(w), 'global', 'FIRST', 'made-up-first-000');
  const names = ['A', 'B', 'C', 'D', 'E', 'F'].map((l) => `DEMO_${l}`);
  await Promise.all(
    names.map(
      (name) =>
        new Promise((done, fail) => {
          const child = spawn(process.execPath, [CLI, '--root', w.root, 'set', name, '--stdin', '--scope', 'global'], { env: { ...process.env, ...w.env } });
          child.stdin.end(`made-up-${name}-000`);
          child.on('close', (code) => (code === 0 ? done() : fail(new Error(`${name} exited ${code}`))));
        }),
    ),
  );
  assert.deepEqual(Object.keys(vault.values(where(w)).values).sort(), ['FIRST', ...names].sort());
  assert.ok(!fs.existsSync(path.join(w.home, '.lock')), 'the lock is let go');
});
