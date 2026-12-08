import { after, afterEach, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { requireFromRepo, resetState, state } from '../support/fake-vscode.mjs';

const extension = requireFromRepo('extensions/background-images/src/extension.js');
const repoRoot = new URL('../../extensions/background-images/', import.meta.url).pathname;

// A 1×1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

let server;
let origin;
before(async () => {
  server = http.createServer((request, response) => {
    if (request.url === '/art/sunset.png') response.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
    else response.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

let root;
let storage;
let context;
const cacheDir = () => path.join(root, 'app', 'out', 'vs', 'code', 'browser', 'workbench', 'background-images-cache');
const storedState = () => JSON.parse(fs.readFileSync(path.join(storage, 'state.json'), 'utf8'));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'background-images-extension-'));
  storage = path.join(root, 'globalStorage');
  const extensionPath = path.join(root, 'extension');
  fs.mkdirSync(path.join(extensionPath, 'dist', 'page'), { recursive: true });
  fs.writeFileSync(path.join(extensionPath, 'dist', 'page', 'page.js'), '');
  fs.mkdirSync(path.join(extensionPath, 'media'), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'media', 'pane.html'), path.join(extensionPath, 'media', 'pane.html'));
  const workbench = path.dirname(cacheDir());
  fs.mkdirSync(workbench, { recursive: true });
  fs.writeFileSync(path.join(workbench, 'workbench.html'), '<html></html>');
  resetState({ appRoot: path.join(root, 'app') });
  const globalState = new Map();
  context = {
    extensionPath,
    extensionUri: extensionPath,
    globalStorageUri: { fsPath: storage },
    subscriptions: [],
    globalState: { get: (key) => globalState.get(key), update: async (key, value) => { globalState.set(key, value); } },
  };
});
afterEach(() => {
  for (const subscription of context.subscriptions) subscription.dispose();
  fs.rmSync(root, { recursive: true, force: true });
});

// Waits until check() returns something truthy, e.g. a message the pane received.
async function eventually(check) {
  for (let tries = 0; tries < 200; tries += 1) {
    const value = check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out');
}

// Activates the extension and opens its pane. Returns what the pane received and how to message it.
async function activateWithPane() {
  extension.activate(context);
  const pane = { posted: [] };
  state.webviewProviders['backgroundImages.pane'].resolveWebviewView({
    webview: { cspSource: 'csp', asWebviewUri: (uri) => uri, onDidReceiveMessage(listener) { pane.send = listener; }, postMessage: async (message) => pane.posted.push(message) },
    onDidDispose() {},
  });
  pane.lastState = () => pane.posted.findLast((message) => message.type === 'state');
  await eventually(() => pane.lastState());
  return pane;
}

test('the 0.7.0 preview setting is imported at activation and shown', async () => {
  state.config['backgroundVideo.images'] = { sidebar: { urls: [`${origin}/art/sunset.png`], rotate: true, interval: 60 } };
  const pane = await activateWithPane();
  const { layers } = await eventually(() => pane.posted.find((message) => message.layers?.areas.sidebar));
  assert.deepEqual({ ...layers.areas.sidebar, files: [], current: layers.areas.sidebar.files[0] === layers.areas.sidebar.current }, { files: [], current: true, opacity: 0.4, fit: 'cover', rotate: true, interval: 60 });
  assert.ok(fs.existsSync(path.join(cacheDir(), layers.areas.sidebar.files[0])));
  assert.deepEqual(state.executed.find((args) => args[0] === 'setContext'), ['setContext', 'backgroundImages.enabled', true]);
});

test('an upload is checked, saved for every workspace and added to its area', async () => {
  const pane = await activateWithPane();
  await pane.send({ type: 'upload', area: 'editor', name: 'Dot.PNG', bytes: new Uint8Array(PNG) });
  assert.deepEqual(pane.posted.findLast((message) => message.type === 'uploaded'), { type: 'uploaded', name: 'Dot.PNG' });
  assert.deepEqual(fs.readdirSync(path.join(storage, 'saved')), ['Dot.png']);
  assert.deepEqual(storedState().areas.editor.images, [{ saved: 'Dot.png' }]);
  assert.equal(pane.lastState().layers.areas.editor.files.length, 1);

  await pane.send({ type: 'upload', area: 'editor', name: 'page.png', bytes: new Uint8Array(Buffer.from('<html></html>')) });
  assert.match(pane.posted.findLast((message) => message.type === 'uploaded').error, /isn't a PNG/);
  assert.deepEqual(fs.readdirSync(path.join(storage, 'saved')), ['Dot.png']);
});

test('a URL added from the pane can be saved, and then outlives its URL', async () => {
  const pane = await activateWithPane();
  await pane.send({ type: 'change', action: 'add', area: 'panel', url: `${origin}/art/sunset.png` });
  assert.deepEqual(storedState().areas.panel.images, [{ url: `${origin}/art/sunset.png` }]);
  await pane.send({ type: 'change', action: 'save', area: 'panel', index: 0 });
  assert.deepEqual(storedState().areas.panel.images, [{ url: `${origin}/art/sunset.png`, saved: 'sunset.png' }]);
  assert.deepEqual(fs.readFileSync(path.join(storage, 'saved', 'sunset.png')), PNG);

  await pane.send({ type: 'change', action: 'add', area: 'panel', url: `${origin}/missing.png` });
  assert.equal(storedState().areas.panel.images.length, 1, 'a URL that fails to download is not added');
  assert.ok(state.errors.some(([message]) => /404/.test(message)));
});

test('Hide turns images off in every window and Show brings them back', async () => {
  const pane = await activateWithPane();
  await pane.send({ type: 'upload', area: 'fullscreen', name: 'dot.png', bytes: new Uint8Array(PNG) });
  await state.registered['backgroundImages.hide']();
  assert.equal(storedState().enabled, false);
  assert.deepEqual(pane.lastState().layers.areas, {});
  assert.deepEqual(state.executed.findLast((args) => args[0] === 'setContext'), ['setContext', 'backgroundImages.enabled', false]);
  await state.registered['backgroundImages.show']();
  assert.equal(pane.lastState().layers.areas.fullscreen.files.length, 1);
});

test('fit and opacity are kept per area', async () => {
  const pane = await activateWithPane();
  await pane.send({ type: 'change', action: 'fit', area: 'editor', value: 'contain' });
  await pane.send({ type: 'change', action: 'fit', area: 'editor', value: 'stretch' });
  await pane.send({ type: 'change', action: 'opacity', area: 'editor', value: 0.8 });
  assert.equal(storedState().areas.editor.fit, 'contain');
  assert.equal(storedState().areas.editor.opacity, 0.8);
  assert.equal(storedState().areas.sidebar.fit, 'cover');
  assert.equal(storedState().areas.sidebar.opacity, 0.4);
});

test('See-through UI is one switch for every area, which Background Video can set', async () => {
  const pane = await activateWithPane();
  await pane.send({ type: 'upload', area: 'editor', name: 'dot.png', bytes: new Uint8Array(PNG) });
  await pane.send({ type: 'change', action: 'seeThrough', value: false });
  assert.equal(storedState().seeThrough, false);
  assert.equal(pane.lastState().layers.seeThrough, false);
  await state.registered['backgroundImages.toggleSeeThrough']();
  assert.equal(storedState().seeThrough, true);
  await state.registered['backgroundImages.setSeeThrough'](false);
  assert.equal(storedState().seeThrough, false);
});

test('Show images can be toggled, set and read by Background Video', async () => {
  await activateWithPane();
  await state.registered['backgroundImages.toggle']();
  assert.equal(storedState().enabled, false);
  assert.equal(await state.registered['backgroundImages.isEnabled'](), false);
  await state.registered['backgroundImages.setEnabled'](true);
  assert.equal(await state.registered['backgroundImages.isEnabled'](), true);
});

test('Background Video\'s shortcuts change images without opening a pane this window never loaded', async () => {
  extension.activate(context);
  await state.registered['backgroundImages.setEnabled'](false, { openPane: false });
  await state.registered['backgroundImages.setSeeThrough'](false, { openPane: false });
  assert.equal(storedState().enabled, false);
  assert.equal(storedState().seeThrough, false);
  assert.ok(!state.executed.some((args) => args[0] === 'backgroundImages.pane.focus'));
  // A change from the Command Palette still opens it, so it reaches this window's page.
  await state.registered['backgroundImages.setEnabled'](true);
  assert.ok(state.executed.some((args) => args[0] === 'backgroundImages.pane.focus'));
});

test('the pane picks the image an area shows, and removing one above it keeps it', async () => {
  const pane = await activateWithPane();
  for (const name of ['one.png', 'two.png', 'three.png']) await pane.send({ type: 'upload', area: 'editor', name, bytes: new Uint8Array(PNG) });
  assert.equal(storedState().areas.editor.current, 0);
  await pane.send({ type: 'change', action: 'current', area: 'editor', index: 2 });
  const { layers, sources } = pane.lastState();
  assert.equal(sources[layers.areas.editor.current].saved, 'three.png');
  await pane.send({ type: 'change', action: 'remove', area: 'editor', index: 0 });
  assert.equal(storedState().areas.editor.current, 1);
  assert.equal(storedState().areas.editor.images[1].saved, 'three.png');
  // Removing the current image falls back to a valid one.
  await pane.send({ type: 'change', action: 'remove', area: 'editor', index: 1 });
  assert.equal(storedState().areas.editor.current, 0);
});
