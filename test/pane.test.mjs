// Run with: node --test --experimental-test-module-mocks test/
// Runs src/pane.js in a vm with a small fake DOM: the webview host frame, the workbench page
// (window.top) and other frames that post to the pane.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as esbuild from 'esbuild';

const repoRoot = new URL('..', import.meta.url).pathname;
const PAGE_ORIGIN = 'https://code.example.com';
let paneScript;

before(async () => {
  // The web components only style the controls, so the bundle leaves them out.
  const stubComponents = {
    name: 'stub-components',
    setup(build) {
      build.onResolve({ filter: /^@vscode-elements\// }, (args) => ({ path: args.path, namespace: 'stub' }));
      build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: '' }));
    },
  };
  const result = await esbuild.build({ entryPoints: [`${repoRoot}src/pane.js`], bundle: true, write: false, format: 'iife', plugins: [stubComponents] });
  paneScript = result.outputFiles[0].text;
});

class FakeElement {
  constructor(id) {
    this.id = id;
    this.listeners = {};
    this.value = '';
    this.textContent = '';
    this.min = '0';
    this.max = '1';
    this.style = { values: {}, getPropertyValue: (key) => this.style.values[key], setProperty: (key, value) => { this.style.values[key] = value; } };
  }

  addEventListener(type, listener) {
    (this.listeners[type] ??= []).push(listener);
  }

  dispatch(type, event = {}) {
    for (const listener of this.listeners[type] ?? []) listener({ target: this, preventDefault() {}, ...event });
  }

  querySelectorAll() {
    return [];
  }

  replaceChildren() {}
}

// Loads the pane and returns handles for talking to it as the page, the extension and strangers.
function loadPane() {
  const elements = new Map();
  const toExtension = [];
  const toTop = [];
  const intervals = [];
  const clock = { now: 1_000_000 };
  let onMessage;
  const document = {
    activeElement: null,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new FakeElement(id));
      return elements.get(id);
    },
    createElement: (tag) => new FakeElement(tag),
  };
  // Messages are copied into this realm, so deepStrictEqual compares them with plain objects.
  const top = { postMessage: (message, targetOrigin) => toTop.push({ message: structuredClone(message), targetOrigin }), length: 0 };
  const sandbox = {
    document,
    Date: { now: () => clock.now },
    setInterval: (callback, ms) => intervals.push({ callback, ms }),
    acquireVsCodeApi: () => ({ postMessage: (message) => toExtension.push(structuredClone(message)) }),
    addEventListener(type, listener) {
      if (type === 'message') onMessage = listener;
    },
    URL,
    JSON,
    Math,
    String,
    Number,
    Object,
  };
  sandbox.window = sandbox;
  sandbox.top = top;
  vm.createContext(sandbox);
  // window.top is the workbench page; window.parent is useless, as VS Code sets it to window.
  sandbox.window.top = top;
  vm.runInContext(paneScript, sandbox);
  // The host frame's only child is the pane's own window, the context's global object.
  const host = { length: 1, 0: vm.runInContext('globalThis', sandbox) };
  const stranger = { length: 0 };
  return {
    element: (id) => document.getElementById(id),
    elements,
    toExtension,
    toTop,
    sentToPage: () => toTop.filter((entry) => entry.message.action !== 'hello'),
    fromPage: (status = {}, source = top, origin = PAGE_ORIGIN) => onMessage({ data: { source: 'background-video-page', url: '', duration: 0, ...status }, source, origin }),
    fromExtension: (message, source = host) => onMessage({ data: message, source, origin: 'https://webview.example' }),
    advance(ms) {
      clock.now += ms;
      for (const { callback } of intervals) callback();
    },
  };
}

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

test('commands wait again once the page has gone silent', () => {
  const pane = loadPane();
  pane.fromPage();
  pane.advance(6000);
  pane.fromExtension({ type: 'relay', id: 4, action: 'close' });
  assert.equal(pane.sentToPage().some((entry) => entry.message.action === 'close'), false);
  pane.fromPage();
  assert.equal(pane.sentToPage().some((entry) => entry.message.action === 'close'), true);
});

test('every control the pane uses is in pane.html, and the test-only mirror control is gone', () => {
  const pane = loadPane();
  const html = fs.readFileSync(`${repoRoot}media/pane.html`, 'utf8');
  const ids = [...pane.elements.keys()];
  assert.ok(ids.length > 10);
  for (const id of ids) assert.match(html, new RegExp(`id="${id}"`), `pane.html has no #${id}`);
  assert.doesNotMatch(html, /id="mirror"/);
  assert.equal(pane.elements.has('mirror'), false);
});
