// A small fake DOM for running a side pane's script in a vm: the webview host frame, the workbench
// page (window.top) and other frames that post to the pane. Timers are node:test's mock timers.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import vm from 'node:vm';
import * as esbuild from 'esbuild';

export const PAGE_ORIGIN = 'https://code.example.com';

// Bundles a pane script, e.g. extensions/background-video/src/pane.js. The web components only
// style the controls, so the bundle leaves them out.
export async function bundlePane(entry) {
  const stubComponents = {
    name: 'stub-components',
    setup(build) {
      build.onResolve({ filter: /^@vscode-elements\// }, (args) => ({ path: args.path, namespace: 'stub' }));
      build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: '' }));
    },
  };
  const result = await esbuild.build({ entryPoints: [entry], bundle: true, write: false, format: 'iife', plugins: [stubComponents] });
  return result.outputFiles[0].text;
}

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

  setAttribute(name, value) {
    (this.attributes ??= {})[name] = String(value);
  }
}

// Loads a bundled pane script and returns handles for talking to it as the page, the extension and
// strangers. pageSource is what the page's messages carry, e.g. 'background-video-page'.
export function loadPane(paneScript, pageSource = 'background-video-page') {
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
    addEventListener() {},
    body: { classList: { add() {}, remove() {} } },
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
    fromPage: (status = {}, source = top, origin = PAGE_ORIGIN) => onMessage({ data: { source: pageSource, url: '', duration: 0, ...status }, source, origin }),
    fromExtension: (message, source = host) => onMessage({ data: message, source, origin: 'https://webview.example' }),
    // Any message event, e.g. raw({ data, source: top }).
    raw: (event) => onMessage({ origin: PAGE_ORIGIN, ...event }),
    top,
    // A timer set while another fires waits for the next tick, so time moves in small steps.
    advance(milliseconds) {
      for (let step = 0; step < milliseconds; step += 100) mock.timers.tick(Math.min(100, milliseconds - step));
    },
  };
}
