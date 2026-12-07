import { after, afterEach, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { requireFromRepo, resetState, secrets, state } from './support/fake-vscode.mjs';

const { ImageStore, compactGroups, imageUrlProblem, normalizeGroups } = requireFromRepo('src/images.js');
const extension = requireFromRepo('src/extension.js');

// A 1×1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

// Serves /a.png and /b.png, a page at /page.html (sent as image/png, to show the bytes are checked),
// and /private/c.png only with neil's password. Each request's Authorization header is recorded.
let server;
let origin;
const requests = [];
before(async () => {
  server = http.createServer((request, response) => {
    requests.push({ url: request.url, authorization: request.headers.authorization });
    const authorized = request.headers.authorization === `Basic ${Buffer.from('neil:secret').toString('base64')}`;
    if (request.url === '/a.png' || request.url === '/b.png' || (request.url === '/private/c.png' && authorized)) {
      response.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
    } else if (request.url === '/page.html') {
      response.writeHead(200, { 'content-type': 'image/png' }).end('<!DOCTYPE html><html><script>alert(1)</script></html>');
    } else {
      response.writeHead(request.url.startsWith('/private/') ? 401 : 404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

let root;
let directory;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'background-images-'));
  directory = path.join(root, 'app', 'out', 'vs', 'code', 'browser', 'workbench', 'background-video-images');
  requests.length = 0;
  resetState({ appRoot: path.join(root, 'app') });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const store = (authorizationFor = async () => '') => new ImageStore(() => directory, authorizationFor);

test('sync downloads each image once, writes the layers and removes images no area uses', async () => {
  const images = store();
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, '0123456789abcdef.png'), 'stale');
  const groups = normalizeGroups({
    fullscreen: { urls: [`${origin}/a.png`] },
    editor: { urls: [`${origin}/a.png`, `${origin}/b.png`, `${origin}/missing.png`], rotate: true, interval: 60 },
  });

  const { layers, failures } = await images.sync(groups);

  assert.deepEqual(Object.keys(layers), ['fullscreen', 'editor']);
  assert.equal(layers.editor.files.length, 2);
  assert.match(layers.editor.files[0], /^[0-9a-f]{16}\.png$/);
  assert.equal(layers.fullscreen.files[0], layers.editor.files[0]);
  assert.deepEqual(layers.editor, { ...layers.editor, rotate: true, interval: 60 });
  assert.deepEqual(failures, [{ url: `${origin}/missing.png`, message: 'the server answered 404 Not Found' }]);
  assert.deepEqual(requests.map((request) => request.url).sort(), ['/a.png', '/b.png', '/missing.png']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'layers.json'), 'utf8')), layers);
  assert.deepEqual(fs.readdirSync(directory).sort(), [...new Set(layers.editor.files), 'layers.json'].sort());

  requests.length = 0;
  await images.sync(normalizeGroups({ panel: { urls: [`${origin}/b.png`] } }));
  assert.deepEqual(requests, [], 'stored images are not downloaded again');
  assert.deepEqual(fs.readdirSync(directory).sort(), [layers.editor.files[1], 'layers.json'].sort());
});

test('an image is checked by its bytes, not the server\'s content type', async () => {
  await assert.rejects(store().ensure(`${origin}/page.html`), /isn't a PNG, JPEG, GIF, WebP, AVIF or BMP image/);
  assert.equal(fs.existsSync(directory), false);
});

test('a Library image is downloaded with its source\'s credentials', async () => {
  const authorizationFor = async (url) => (url.startsWith(`${origin}/private/`) ? `Basic ${Buffer.from('neil:secret').toString('base64')}` : '');
  const name = await store(authorizationFor).ensure(`${origin}/private/c.png`);
  assert.match(name, /\.png$/);
  assert.deepEqual(fs.readFileSync(path.join(directory, name)), PNG);
});

test('groups are filled in for every area and only kept in settings when they hold something', () => {
  const groups = normalizeGroups({ editor: { urls: ['https://a/x.jpg', 'https://a/x.jpg', 7], rotate: 1, interval: 3 } });
  assert.deepEqual(Object.keys(groups), ['fullscreen', 'editor', 'sidebar', 'auxiliarybar', 'panel']);
  assert.deepEqual(groups.editor, { urls: ['https://a/x.jpg'], rotate: true, interval: 300 });
  assert.deepEqual(compactGroups(groups), { editor: groups.editor });
});

test('imageUrlProblem asks for http(s) and keeps passwords out of settings', () => {
  assert.equal(imageUrlProblem('https://img.example.com/a.jpg'), undefined);
  assert.match(imageUrlProblem('img.example.com/a.jpg'), /https:\/\//);
  assert.match(imageUrlProblem('file:///etc/passwd'), /https:\/\//);
  assert.match(imageUrlProblem('https://neil:secret@img.example.com/a.jpg'), /Library/);
});

// Activates the extension against the test app root and returns what it posts to its pane and how to message it.
function activateWithPane() {
  const extensionPath = path.join(root, 'extension');
  fs.mkdirSync(path.join(extensionPath, 'dist', 'player'), { recursive: true });
  fs.writeFileSync(path.join(extensionPath, 'dist', 'player', 'player.js'), '');
  fs.mkdirSync(path.join(extensionPath, 'media'), { recursive: true });
  fs.copyFileSync(new URL('../media/pane.html', import.meta.url), path.join(extensionPath, 'media', 'pane.html'));
  fs.mkdirSync(path.dirname(directory), { recursive: true });
  fs.writeFileSync(path.join(path.dirname(directory), 'workbench.html'), '<html></html>');
  const context = { extensionPath, extensionUri: extensionPath, subscriptions: [], secrets, globalState: { get: () => undefined, update: async () => {} } };
  extension.activate(context);
  const pane = { posted: [] };
  state.webviewProviders['backgroundVideo.pane'].resolveWebviewView({
    webview: { cspSource: 'csp', asWebviewUri: (uri) => uri, onDidReceiveMessage(listener) { pane.send = listener; }, postMessage: async (message) => pane.posted.push(message) },
    onDidDispose() {},
  });
  return pane;
}

test('a Library image click asks for an area, saves it and sends the layers to the pane', async () => {
  state.config.webdavSources = [{ name: 'private', url: `${origin}/private/`, username: 'neil' }];
  state.secrets.set(`webdav:neil@${origin}/private/`, 'secret');
  const { posted } = activateWithPane();

  state.quickPicks = ['sidebar'];
  await state.registered['backgroundVideo.addImage'](`${origin}/private/c.png`);
  assert.deepEqual(state.errors, []);
  assert.deepEqual(state.config.images, { sidebar: { urls: [`${origin}/private/c.png`], rotate: false, interval: 300 } });

  // The settings change starts a sync, which sends the pane the new layers.
  const withLayers = () => posted.find((message) => message.settings?.layers?.sidebar);
  for (let tries = 0; tries < 100 && !withLayers(); tries += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  const { settings } = withLayers();
  assert.deepEqual(settings.layers.sidebar.files, fs.readdirSync(directory).filter((name) => name.endsWith('.png')));
  assert.deepEqual(settings.images.sidebar.urls, [`${origin}/private/c.png`]);
  assert.ok(requests.some((request) => request.url === '/private/c.png' && request.authorization?.startsWith('Basic ')));
  assert.ok(!JSON.stringify(posted).includes(Buffer.from('neil:secret').toString('base64')), 'the credentials never reach the pane');
});

test('quick changes from the pane each start from the one before', async () => {
  state.config.images = { editor: { urls: [`${origin}/a.png`] } };
  const pane = activateWithPane();
  await Promise.all([
    pane.send({ type: 'image', action: 'rotate', area: 'editor', value: true }),
    pane.send({ type: 'image', action: 'interval', area: 'editor', value: 60 }),
  ]);
  assert.deepEqual(state.config.images, { editor: { urls: [`${origin}/a.png`], rotate: true, interval: 60 } });
});
