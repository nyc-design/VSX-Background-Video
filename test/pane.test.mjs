// Runs src/pane.js in a vm with a small fake DOM: the webview host frame, the workbench page
// (window.top) and other frames that post to the pane. Timers are node:test's mock timers.
import { afterEach, before, beforeEach, mock, test } from 'node:test';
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
beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 }));
afterEach(() => mock.timers.reset());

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

  append(...children) {
    this.children = [...(this.children ?? []), ...children];
  }

  replaceChildren(...children) {
    this.children = children;
  }
}

// Loads the pane and returns handles for talking to it as the page, the extension and strangers.
function loadPane() {
  const elements = new Map();
  const toExtension = [];
  const toTop = [];
  // The pane's timers that are still due to fire, so a test can check nothing is left running.
  const pendingTimers = new Set();
  let onMessage;
  let paneState;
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
    Date,
    setTimeout(callback, milliseconds) {
      const timer = setTimeout(() => {
        pendingTimers.delete(timer);
        callback();
      }, milliseconds);
      pendingTimers.add(timer);
      return timer;
    },
    clearTimeout(timer) {
      pendingTimers.delete(timer);
      clearTimeout(timer);
    },
    setInterval: () => assert.fail('the pane uses no interval'),
    acquireVsCodeApi: () => ({
      postMessage: (message) => toExtension.push(structuredClone(message)),
      getState: () => paneState,
      setState: (state) => { paneState = state; },
    }),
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
    pendingTimers,
    hellos: () => toTop.filter((entry) => entry.message.action === 'hello').length,
    sentToPage: () => toTop.filter((entry) => entry.message.action !== 'hello'),
    fromPage: (status = {}, source = top, origin = PAGE_ORIGIN) => onMessage({ data: { source: 'background-video-page', url: '', duration: 0, ...status }, source, origin }),
    fromExtension: (message, source = host) => onMessage({ data: message, source, origin: 'https://webview.example' }),
    // A timer set while another fires waits for the next tick, so time moves in small steps.
    advance(milliseconds) {
      for (let step = 0; step < milliseconds; step += 100) mock.timers.tick(Math.min(100, milliseconds - step));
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

test('every control the pane uses is in pane.html', () => {
  const pane = loadPane();
  const html = fs.readFileSync(`${repoRoot}media/pane.html`, 'utf8');
  const ids = [...pane.elements.keys()];
  assert.ok(ids.length > 10);
  for (const id of ids) assert.match(html, new RegExp(`id="${id}"`), `pane.html has no #${id}`);
});

test('the Images section edits the chosen area through the extension', () => {
  const pane = loadPane();
  const images = { editor: { urls: ['https://img.example.com/a.jpg', 'https://img.example.com/b.png'], rotate: true, interval: 600 } };
  pane.fromExtension({ type: 'settings', settings: { shortcuts: {}, images, imageFailures: [{ url: 'https://img.example.com/b.png', message: '404' }] } });
  pane.element('image-area').dispatch('change', { target: { value: 'editor' } });

  const rows = pane.element('image-list').children;
  assert.deepEqual(rows.map((row) => row.children[0].textContent), ['a.jpg', 'b.png']);
  assert.equal(rows[1].children[0].className, 'name failed');
  assert.equal(pane.element('image-rotate').checked, true);
  assert.equal(pane.element('image-interval-value').textContent, '10 min');

  rows[0].children[1].dispatch('click');
  pane.element('image-interval').value = '2';
  pane.element('image-interval').dispatch('change');
  pane.element('image-rotate').dispatch('change', { target: { checked: false } });
  assert.deepEqual(pane.toExtension.filter((message) => message.type === 'image'), [
    { type: 'image', action: 'remove', area: 'editor', url: 'https://img.example.com/a.jpg' },
    { type: 'image', action: 'interval', area: 'editor', value: 60 },
    { type: 'image', action: 'rotate', area: 'editor', value: false },
  ]);
});

test('a typed image URL stays in the field until the extension has added it', () => {
  const pane = loadPane();
  pane.element('image-url').value = 'https://img.example.com/c.webp';
  pane.element('image-form').dispatch('submit');
  assert.deepEqual(pane.toExtension.filter((message) => message.type === 'image'), [
    { type: 'image', action: 'add', area: 'fullscreen', url: 'https://img.example.com/c.webp' },
  ]);
  pane.fromExtension({ type: 'settings', settings: { shortcuts: {}, images: {} } });
  assert.equal(pane.element('image-url').value, 'https://img.example.com/c.webp');
  pane.fromExtension({ type: 'settings', settings: { shortcuts: {}, images: { fullscreen: { urls: ['https://img.example.com/c.webp'], rotate: false, interval: 300 } } } });
  assert.equal(pane.element('image-url').value, '');
});

test('the page gets the image layers once the extension has synced them', () => {
  const pane = loadPane();
  pane.fromPage();
  pane.fromExtension({ type: 'settings', settings: { shortcuts: {} } });
  assert.equal('layers' in pane.sentToPage().at(-1).message.value, false);
  const layers = { panel: { files: ['3f9c0a1be2d47781.jpg'], rotate: false, interval: 300 } };
  pane.fromExtension({ type: 'settings', settings: { shortcuts: {}, layers } });
  assert.deepEqual(pane.sentToPage().at(-1).message, { source: 'background-video-pane', action: 'display', value: { layers } });
});
