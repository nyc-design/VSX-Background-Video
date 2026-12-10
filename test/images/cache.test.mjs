import { after, afterEach, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { requireFromRepo } from '../support/fake-vscode.mjs';

const { ImageCache, imageUrlProblem } = requireFromRepo('extensions/background-images/src/cache.js');
const { Store, normalizeState } = requireFromRepo('extensions/background-images/src/store.js');

// A 1×1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

// Serves /a.png and /b.png, and a page at /page.html sent as image/png, to show the bytes are checked.
let server;
let origin;
const requests = [];
before(async () => {
  server = http.createServer((request, response) => {
    requests.push(request.url);
    if (request.url === '/a.png' || request.url === '/b.png') response.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
    else if (request.url === '/page.html') response.writeHead(200, { 'content-type': 'image/png' }).end('<!DOCTYPE html><html><script>alert(1)</script></html>');
    else response.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

let root;
let cacheDir;
let store;
let cache;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'background-images-cache-'));
  cacheDir = path.join(root, 'cache');
  store = new Store(path.join(root, 'storage'));
  cache = new ImageCache(() => cacheDir, store);
  requests.length = 0;
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const stateWith = (areas, extra = {}) => normalizeState({ areas, ...extra });
const readLayers = (file = 'layers.json') => JSON.parse(fs.readFileSync(path.join(cacheDir, file), 'utf8'));
// Makes a file in the cache folder look days old. A file under five minutes old is never removed, e.g. age('layers/abc.json', 31).
const DAY_MS = 24 * 60 * 60 * 1000;
const age = (file, days = 1) => fs.utimesSync(path.join(cacheDir, file), new Date(Date.now() - days * DAY_MS), new Date(Date.now() - days * DAY_MS));
const cachedNames = () => fs.readdirSync(cacheDir).filter((name) => name !== 'layers').sort();

test('sync fetches each image once, writes the layers and removes files no area uses', async () => {
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(cacheDir, '0123456789abcdef.png'), 'stale');
  age('0123456789abcdef.png');
  const { layers, failures } = await cache.sync(stateWith({
    fullscreen: { images: [{ url: `${origin}/a.png` }], fit: 'contain' },
    editor: { images: [{ url: `${origin}/a.png` }, { url: `${origin}/b.png` }, { url: `${origin}/missing.png` }], rotate: true, interval: 60 },
  }));

  assert.deepEqual(Object.keys(layers.areas), ['fullscreen', 'editor']);
  assert.equal(layers.seeThrough, true);
  assert.equal(layers.areas.fullscreen.fit, 'contain');
  assert.equal(layers.areas.fullscreen.files[0], layers.areas.editor.files[0]);
  assert.deepEqual({ ...layers.areas.editor, files: [], current: layers.areas.editor.files.includes(layers.areas.editor.current) }, { files: [], current: true, opacity: 0.4, fit: 'cover', rotate: true, interval: 60 });
  assert.deepEqual(failures, [{ image: { url: `${origin}/missing.png` }, message: 'the server answered 404 Not Found' }]);
  assert.deepEqual(requests.sort(), ['/a.png', '/b.png', '/missing.png']);
  assert.deepEqual(readLayers(), layers);
  assert.deepEqual(cachedNames(), [...layers.areas.editor.files, 'layers.json'].sort());

  requests.length = 0;
  await cache.sync(stateWith({ panel: { images: [{ url: `${origin}/b.png` }] } }));
  assert.deepEqual(requests, [], 'cached images are not downloaded again');
  assert.deepEqual(cachedNames(), [...layers.areas.editor.files, 'layers.json'].sort(), 'a file just fetched is kept: another window may be about to name it');
  age(layers.areas.editor.files[0]);
  await cache.sync(stateWith({ panel: { images: [{ url: `${origin}/b.png` }] } }));
  assert.deepEqual(cachedNames(), [layers.areas.editor.files[1], 'layers.json'].sort());
});

test('a window with its own images gets its own layers file, and the default layers stay as they were', async () => {
  const defaults = stateWith({ editor: { images: [{ url: `${origin}/a.png` }] } });
  const own = stateWith({ editor: { images: [{ url: `${origin}/b.png` }], fit: 'contain' } });
  const { layers } = await cache.sync(own, defaults, 'window-one');
  assert.equal(layers.areas.editor.fit, 'contain');
  assert.deepEqual(readLayers('layers/window-one.json'), layers);
  const defaultFile = readLayers().areas.editor.files[0];
  assert.notEqual(defaultFile, layers.areas.editor.files[0]);

  // A second window that shows only the default images leaves the first window's file in the cache.
  for (const name of cachedNames()) age(name);
  await cache.sync(defaults, defaults, 'window-two');
  assert.deepEqual(cachedNames(), [defaultFile, layers.areas.editor.files[0], 'layers.json'].sort());

  // A layers file no window has written for a month no longer holds its images.
  age('layers/window-one.json', 31);
  await cache.sync(defaults, defaults, 'window-two');
  assert.deepEqual(cachedNames(), [defaultFile, 'layers.json'].sort());
  assert.deepEqual(fs.readdirSync(path.join(cacheDir, 'layers')), ['window-two.json']);
});

test('a saved image is copied from the store, and copied again when the file changes', async () => {
  const name = store.saveFile(PNG, 'dot.png', 'png');
  const first = (await cache.sync(stateWith({ editor: { images: [{ saved: name }] } }))).layers.areas.editor.files[0];
  assert.deepEqual(fs.readFileSync(path.join(cacheDir, first)), PNG);
  fs.utimesSync(store.savedPath(name), new Date(), new Date(Date.now() + 5000));
  age(first);
  const second = (await cache.sync(stateWith({ editor: { images: [{ saved: name }] } }))).layers.areas.editor.files[0];
  assert.notEqual(second, first);
  assert.equal(fs.existsSync(path.join(cacheDir, first)), false);
});

test('while turned off the page gets no areas, and nothing is fetched or removed', async () => {
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(cacheDir, '0123456789abcdef.png'), 'kept');
  const { layers } = await cache.sync(stateWith({ editor: { images: [{ url: `${origin}/a.png` }] } }, { enabled: false }));
  assert.deepEqual(layers.areas, {});
  assert.deepEqual(requests, []);
  assert.ok(fs.existsSync(path.join(cacheDir, '0123456789abcdef.png')));
});

test('a short video is accepted by its bytes, and an MKV is not', async () => {
  // The start of an MP4 (an ftyp box) and of a Matroska file.
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(12)]);
  const name = store.saveFile(mp4, 'loop.mp4', 'mp4');
  const { layers } = await cache.sync(stateWith({ editor: { images: [{ saved: name }] } }));
  assert.match(layers.areas.editor.files[0], /\.mp4$/);
  const { checkMedia } = requireFromRepo('extensions/background-images/src/cache.js');
  assert.equal(await checkMedia(mp4), 'mp4');
  await assert.rejects(checkMedia(Buffer.concat([Buffer.from('1a45dfa3a34286810142f7810142f2810442f381084282886d6174726f736b61', 'hex'), Buffer.alloc(16)])), /MP4, MOV or WebM/);
});

test('an image is checked by its bytes, not the server\'s content type', async () => {
  await assert.rejects(cache.ensure({ url: `${origin}/page.html` }), /isn't a PNG, JPEG, GIF, WebP, AVIF or BMP image, or an MP4, MOV or WebM video/);
  assert.equal(fs.existsSync(cacheDir), false);
});

test('imageUrlProblem asks for http(s) and keeps passwords out of the state', () => {
  assert.equal(imageUrlProblem('https://img.example.com/a.jpg'), undefined);
  assert.match(imageUrlProblem('img.example.com/a.jpg'), /https:\/\//);
  assert.match(imageUrlProblem('file:///etc/passwd'), /https:\/\//);
  assert.match(imageUrlProblem('https://neil:secret@img.example.com/a.jpg'), /upload the file/);
});
