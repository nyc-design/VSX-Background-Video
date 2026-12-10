import { after, afterEach, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { requireFromRepo, resetState, state } from '../support/fake-vscode.mjs';

const extension = requireFromRepo('extensions/background-images/src/extension.js');
const { StateFile, Store, normalizeWorkspaceState } = requireFromRepo('extensions/background-images/src/store.js');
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
let workspaceStorage;
const cacheDir = () => path.join(root, 'app', 'out', 'vs', 'code', 'browser', 'workbench', 'background-images-cache');
const storedState = () => JSON.parse(fs.readFileSync(path.join(storage, 'state.json'), 'utf8'));
const workspaceState = () => new StateFile(workspaceStorage, normalizeWorkspaceState).read();
// Gives the context an opened folder, whose storage holds the folder's own images.
function openFolder() {
  context.storageUri = { fsPath: workspaceStorage };
  state.workspaceFolders = [{ uri: { path: '/workspaces/app', scheme: 'file' } }];
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'background-images-extension-'));
  storage = path.join(root, 'globalStorage');
  workspaceStorage = path.join(root, 'workspaceStorage');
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

test('the stored images are shown at activation', async () => {
  await new Store(storage).update((next) => { next.areas.sidebar = { ...next.areas.sidebar, images: [{ url: `${origin}/art/sunset.png` }], rotate: true, interval: 60 }; });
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

test('See-through UI is one switch for every area', async () => {
  const pane = await activateWithPane();
  await pane.send({ type: 'upload', area: 'editor', name: 'dot.png', bytes: new Uint8Array(PNG) });
  await pane.send({ type: 'change', action: 'seeThrough', value: false });
  assert.equal(storedState().seeThrough, false);
  assert.equal(pane.lastState().layers.seeThrough, false);
  await state.registered['backgroundImages.toggleSeeThrough']();
  assert.equal(storedState().seeThrough, true);
});

test('Show or Hide Images opens the pane this window never loaded, so the change reaches its page', async () => {
  extension.activate(context);
  await state.registered['backgroundImages.toggle']();
  assert.equal(storedState().enabled, false);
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

test('a folder\'s own images start as the default ones, change without touching them, and can join them', async () => {
  await new Store(storage).update((next) => { next.areas.editor.images = [{ url: `${origin}/art/sunset.png` }]; });
  openFolder();
  const pane = await activateWithPane();
  assert.equal(pane.lastState().state.workspace, true);
  await pane.send({ type: 'change', action: 'own', area: 'editor', value: true });
  assert.deepEqual(workspaceState().areas.editor.images, [{ url: `${origin}/art/sunset.png` }]);
  assert.equal(pane.lastState().state.areas.editor.own, true);

  await pane.send({ type: 'upload', area: 'editor', name: 'dot.png', bytes: new Uint8Array(PNG) });
  await pane.send({ type: 'change', action: 'remove', area: 'editor', index: 0 });
  await pane.send({ type: 'change', action: 'fit', area: 'editor', value: 'contain' });
  assert.deepEqual(workspaceState().areas.editor.images, [{ saved: 'dot.png' }]);
  assert.deepEqual(storedState().areas.editor.images, [{ url: `${origin}/art/sunset.png` }], 'the default list is as it was');
  assert.equal(storedState().areas.editor.fit, 'cover');

  // This window shows its own image; a window on another folder reads layers.json, which still has the default one.
  const key = Buffer.from('/workspaces/app').toString('base64url');
  const readLayers = (file) => JSON.parse(fs.readFileSync(path.join(cacheDir(), file), 'utf8')).areas.editor;
  assert.deepEqual(readLayers(`layers/${key}.json`), pane.lastState().layers.areas.editor);
  assert.equal(readLayers(`layers/${key}.json`).fit, 'contain');
  assert.notDeepEqual(readLayers('layers.json').files, readLayers(`layers/${key}.json`).files);

  await pane.send({ type: 'change', action: 'addToDefault', area: 'editor', index: 0 });
  await pane.send({ type: 'change', action: 'addToDefault', area: 'editor', index: 0 });
  assert.deepEqual(storedState().areas.editor.images, [{ url: `${origin}/art/sunset.png` }, { saved: 'dot.png' }]);

  // Reset starts the folder's list over from the default one, only once the user agrees.
  await pane.send({ type: 'change', action: 'resetOwn', area: 'editor' });
  assert.deepEqual(workspaceState().areas.editor.images, [{ saved: 'dot.png' }]);
  assert.match(state.warnings.at(-1)[0], /Replace this workspace's .* images with the default list/);
  state.warningChoice = 'Reset';
  await pane.send({ type: 'change', action: 'resetOwn', area: 'editor' });
  assert.deepEqual(workspaceState().areas.editor.images, storedState().areas.editor.images);
  assert.equal(workspaceState().areas.editor.fit, 'cover');
  assert.equal(workspaceState().areas.editor.own, true);
  await pane.send({ type: 'change', action: 'remove', area: 'editor', index: 0 });
  assert.deepEqual(workspaceState().areas.editor.images, [{ saved: 'dot.png' }]);

  // Back to the default list; the folder's own list is kept for next time.
  await pane.send({ type: 'change', action: 'own', area: 'editor', value: false });
  assert.equal(pane.lastState().state.areas.editor.images.length, 2);
  assert.deepEqual(workspaceState().areas.editor.images, [{ saved: 'dot.png' }]);
});

test('a window with no folder changes the default images, and ignores a request for its own', async () => {
  const pane = await activateWithPane();
  assert.equal(pane.lastState().state.workspace, false);
  await pane.send({ type: 'change', action: 'own', area: 'editor', value: true });
  assert.equal(pane.lastState().state.areas.editor.own, false);
  assert.equal(fs.existsSync(path.join(cacheDir(), 'layers')), false);
});

test('a change another machine made shows when the window gets the focus, even if no file event came', async () => {
  const pane = await activateWithPane();
  // Written straight to the file, and read on focus before the watcher's delay has passed.
  fs.writeFileSync(path.join(storage, 'state.json'), JSON.stringify({ areas: { panel: { images: [{ url: `${origin}/art/sunset.png` }] } } }));
  for (const listener of state.windowStateListeners) listener({ focused: false });
  assert.equal(pane.lastState().layers.areas.panel, undefined);
  for (const listener of state.windowStateListeners) listener({ focused: true });
  await eventually(() => pane.lastState().layers.areas.panel);
});

test('a reload is offered only when the page never answered the pane', async () => {
  const pane = await activateWithPane();
  await pane.send({ type: 'pageScript', added: false });
  assert.deepEqual(state.infos, []);
  await pane.send({ type: 'pageSilent' });
  await pane.send({ type: 'pageSilent' });
  assert.equal(state.infos.length, 1);
  assert.match(state.infos[0][0], /Reload the window to start it/);
});
