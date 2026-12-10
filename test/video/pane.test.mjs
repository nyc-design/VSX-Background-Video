// Runs the Player pane (extensions/background-video/src/pane.js) in a fake DOM (see support/fake-pane.mjs).
import { afterEach, before, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PAGE_ORIGIN, bundlePane, loadPane as loadPaneScript } from '../support/fake-pane.mjs';

// The Background Video extension's folder.
const repoRoot = new URL('../../extensions/background-video/', import.meta.url).pathname;
let paneScript;

before(async () => { paneScript = await bundlePane(`${repoRoot}src/pane.js`); });
beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 }));
afterEach(() => mock.timers.reset());
const loadPane = () => loadPaneScript(paneScript);

test('Enter in the URL field opens the video once', () => {
  const pane = loadPane();
  pane.element('url').value = 'https://dav.example.com/a.mkv';
  // The field's own Enter handling submits the form; the pane adds no second path.
  pane.element('url').dispatch('keydown', { key: 'Enter' });
  pane.element('open-form').dispatch('submit');
  assert.deepEqual(pane.toExtension.filter((message) => message.type === 'open'), [{ type: 'open', url: 'https://dav.example.com/a.mkv' }]);
});

test('a relayed open waits for the page, goes only to its origin, and is acknowledged', () => {
  const pane = loadPane();
  const value = { url: 'https://dav.example.com/a.mkv', authorization: 'Basic bmVpbDpzZWNyZXQ=' };
  pane.fromExtension({ type: 'relay', id: 7, action: 'open', value });
  assert.deepEqual(pane.sentToPage(), []);
  assert.equal(pane.toExtension.some((message) => message.type === 'relayed'), false);

  pane.fromPage();
  const open = pane.sentToPage().find((entry) => entry.message.action === 'open');
  assert.deepEqual(open, { message: { source: 'background-video-pane', action: 'open', value }, targetOrigin: PAGE_ORIGIN });
  assert.deepEqual(pane.toExtension.find((message) => message.type === 'relayed'), { type: 'relayed', id: 7, ok: true, error: undefined });
});

test('the hello carries nothing and is the only message sent to any origin', () => {
  const pane = loadPane();
  pane.fromPage();
  pane.element('play').dispatch('click');
  pane.advance(2000);
  for (const { message, targetOrigin } of pane.toTop) {
    if (targetOrigin === '*') assert.deepEqual(message, { source: 'background-video-pane', action: 'hello' });
    else assert.equal(targetOrigin, PAGE_ORIGIN);
  }
  assert.ok(pane.toTop.some((entry) => entry.message.action === 'paused'));
});

test('status from a frame other than the page is ignored', () => {
  const pane = loadPane();
  pane.fromExtension({ type: 'relay', id: 1, action: 'open', value: { url: 'https://a/b.mkv', authorization: 'Basic x' } });
  pane.fromPage({ url: 'https://evil.example/' }, { length: 0 }, 'https://evil.example');
  assert.deepEqual(pane.sentToPage(), []);
  assert.equal(pane.toExtension.some((message) => message.type === 'status'), false);
  // The command was held, not lost: the real page gets it.
  pane.fromPage();
  assert.deepEqual(pane.sentToPage().map((entry) => [entry.message.action, entry.targetOrigin]), [['open', PAGE_ORIGIN]]);
});

test('only the webview host frame can relay commands or send settings', () => {
  const pane = loadPane();
  pane.fromPage();
  pane.fromExtension({ type: 'relay', id: 1, action: 'close' }, { length: 0 });
  pane.fromExtension({ type: 'settings', settings: { url: 'https://evil.example/', shortcuts: {} } }, { length: 1, 0: {} });
  assert.deepEqual(pane.sentToPage(), []);
  assert.equal(pane.element('url').value, '');
  // The same messages from the host frame do get through.
  pane.fromExtension({ type: 'relay', id: 2, action: 'close' });
  assert.deepEqual(pane.sentToPage().map((entry) => entry.message.action), ['close']);
});

test('a command the page doesn\'t answer fails back to the extension', () => {
  const pane = loadPane();
  pane.fromExtension({ type: 'relay', id: 3, action: 'togglePlay' });
  pane.advance(6500);
  const answer = pane.toExtension.find((message) => message.type === 'relayed');
  assert.equal(answer.id, 3);
  assert.equal(answer.ok, false);
  assert.match(answer.error, /isn't running/);
});

test('the pane greets the page until it answers, then keeps no timer running', () => {
  const pane = loadPane();
  pane.advance(2000);
  assert.equal(pane.hellos(), 3);
  pane.fromPage();
  pane.advance(10000);
  assert.equal(pane.hellos(), 3);
  // A command that reaches the page leaves nothing waiting either.
  pane.element('play').dispatch('click');
  assert.deepEqual([...pane.pendingTimers], []);
});

test('a page that never answers is reported once the greeting gives up', () => {
  const pane = loadPane();
  pane.advance(7000);
  const hellos = pane.hellos();
  assert.match(pane.element('status').textContent, /isn't running/);
  pane.advance(10000);
  assert.equal(pane.hellos(), hellos);
  assert.deepEqual([...pane.pendingTimers], []);
});

test('a page the pane can neither add the player to nor hear from is reported, so a reload is offered', () => {
  // VS Code Web and the desktop app: the pane can't read the page's document.
  const silent = loadPane();
  silent.fromExtension({ type: 'pageScript', path: 'background-video/player.js?v=1' });
  assert.deepEqual(silent.toExtension.at(-1), { type: 'pageScript', added: false });
  silent.advance(7000);
  assert.equal(silent.toExtension.filter((message) => message.type === 'pageSilent').length, 1);

  // A page that runs the player, even the build before an update, answers, and nothing is reported.
  const running = loadPane();
  running.fromExtension({ type: 'pageScript', path: 'background-video/player.js?v=1' });
  running.advance(2000);
  running.fromPage();
  running.advance(10000);
  assert.equal(running.toExtension.some((message) => message.type === 'pageSilent'), false);
});

test('every control the pane uses is in pane.html', () => {
  const pane = loadPane();
  const html = fs.readFileSync(`${repoRoot}media/pane.html`, 'utf8');
  const ids = [...pane.elements.keys()];
  assert.ok(ids.length > 10);
  for (const id of ids) assert.match(html, new RegExp(`id="${id}"`), `pane.html has no #${id}`);
});
