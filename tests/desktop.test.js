'use strict';
// The desktop app's record of a chat, including a chat that is just starting.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const desktop = require('../scripts/lib/desktop');
const { world, desktopChat, SESSION } = require('./helpers');

// The variables the desktop app sets for the Claude Code it starts.
function appEnv(w, local = 'local_1') {
  return {
    ...w.env,
    CLAUDE_CODE_ENTRYPOINT: 'claude-desktop',
    CLAUDE_CODE_SESSION_ID: SESSION,
    CLAUDE_CODE_HOST_SESSION_ID: local,
    CLAUDE_CODE_ACCOUNT_UUID: 'acct',
    CLAUDE_CODE_ORGANIZATION_UUID: 'org',
  };
}

function recordFile(w, local = 'local_1') {
  return path.join(w.desktop, 'claude-code-sessions', 'acct', 'org', `${local}.json`);
}

test('a known chat is found with its name and sidebar group', (t) => {
  const w = world(t);
  desktopChat(w, { title: 'Billing work', group: 'cg-apps' });
  const info = desktop.lookup(SESSION, { env: appEnv(w) });
  assert.equal(info.title, 'Billing work');
  assert.deepEqual(info.group, { id: 'cg-apps', name: 'Apps' });
  assert.equal(info.warning, undefined);
});

test('a chat whose record does not have its session ID yet is still found, with no warning', (t) => {
  const w = world(t);
  desktopChat(w, { title: null, group: 'cg-web' });
  const file = recordFile(w);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete record.cliSessionId;
  fs.writeFileSync(file, JSON.stringify(record));
  const info = desktop.lookup(SESSION, { env: appEnv(w) });
  assert.equal(info.warning, undefined);
  assert.equal(info.recordFile, file);
  assert.deepEqual(info.group, { id: 'cg-web', name: 'Websites' });
});

test('a chat whose record is not written yet uses its folder, with no warning', (t) => {
  const w = world(t);
  desktopChat(w, { local: 'local_other', sessionId: '99999999-2222-3333-4444-555555555555' });
  assert.equal(desktop.lookup(SESSION, { env: appEnv(w, 'local_new') }), null);
});

test('a record that names another chat is not taken for this one', (t) => {
  const w = world(t);
  desktopChat(w, { local: 'local_1', sessionId: '99999999-2222-3333-4444-555555555555', title: 'Other chat' });
  // Started from inside another chat (its shell): the variables are that chat's.
  const env = { ...appEnv(w), CLAUDE_CODE_SESSION_ID: '99999999-2222-3333-4444-555555555555' };
  assert.equal(desktop.lookup(SESSION, { env }), null);
});

test('inside the app, a chat with no record anywhere still gets the warning', (t) => {
  const w = world(t);
  desktopChat(w, { local: 'local_other', sessionId: '99999999-2222-3333-4444-555555555555' });
  const env = { ...appEnv(w, 'local_new'), CLAUDE_CODE_SESSION_ID: '' };
  assert.match(desktop.lookup(SESSION, { env }).warning, /couldn't find the desktop app's record/);
});

test('a transcript is read once: later looks read only what was added', (t) => {
  const w = world(t);
  const { transcriptTitle } = require('../scripts/lib/where');
  const file = path.join(w.base, 'chat.jsonl');
  const line = (o) => `${JSON.stringify(o)}
`;
  fs.writeFileSync(file, line({ type: 'user', text: 'x'.repeat(3000) }) + line({ type: 'custom-title', customTitle: 'First Name' }));
  const first = transcriptTitle(file);
  assert.equal(first.title, 'First Name');
  assert.equal(first.offset, fs.statSync(file).size);
  fs.appendFileSync(file, line({ type: 'user', text: 'more' }));
  const second = transcriptTitle(file, first);
  assert.equal(second.title, 'First Name', 'kept from the last look');
  fs.appendFileSync(file, line({ type: 'custom-title', customTitle: 'Second Name' }));
  assert.equal(transcriptTitle(file, second).title, 'Second Name');
  // A file that got shorter (replaced) is read again from the start.
  fs.writeFileSync(file, line({ type: 'custom-title', customTitle: 'New' }));
  assert.equal(transcriptTitle(file, { file, offset: 999999, title: 'Old' }).title, 'New');
});

test('the desktop record found once is looked up directly next time', (t) => {
  const w = world(t);
  const { where } = require('./helpers');
  desktopChat(w, { title: 'Billing work', group: 'cg-apps' });
  assert.equal(where(w).chatTitle, 'Billing work');
  const cache = JSON.parse(fs.readFileSync(path.join(w.home, '.sessions', `${SESSION}.cache.json`), 'utf8'));
  assert.equal(cache.record, recordFile(w));
  assert.equal(where(w).project.name, 'Apps');
});
