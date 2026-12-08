import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { requireFromRepo } from '../support/fake-vscode.mjs';

const { Store, normalizeState, savedName } = requireFromRepo('extensions/background-images/src/store.js');

let directory;
beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'background-images-store-')); });
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

test('the state is filled in for every area and bad values fall back to defaults', () => {
  const state = normalizeState({ enabled: false, areas: { editor: { images: [{ url: 'https://a/x.jpg' }, { saved: '../../etc/passwd' }, 7, {}], current: 1, opacity: 7, fit: 'stretch', interval: 3 } } });
  assert.equal(state.enabled, false);
  assert.equal(state.seeThrough, true);
  assert.deepEqual(Object.keys(state.areas), ['fullscreen', 'editor', 'sidebar', 'auxiliarybar', 'panel']);
  assert.equal(normalizeState({ areas: { editor: { images: [{ url: 'https://a/x.jpg' }], current: 4 } } }).areas.editor.current, 0);
  assert.deepEqual(state.areas.editor, { images: [{ url: 'https://a/x.jpg' }, { saved: 'passwd' }], current: 1, opacity: 0.4, fit: 'cover', rotate: false, interval: 300 });
  assert.equal(normalizeState(undefined).enabled, true);
});

test('the opacity every area shared before becomes each area\'s own, and 0 is kept', () => {
  const state = normalizeState({ opacity: 0.7, areas: { panel: { opacity: 0 } } });
  assert.equal(state.areas.editor.opacity, 0.7);
  assert.equal(state.areas.panel.opacity, 0);
});

test('saved names keep the stem, take the checked type and never overwrite', () => {
  assert.equal(savedName('My Photo.JPG', 'jpg', new Set()), 'My Photo.jpg');
  assert.equal(savedName('My Photo.png', 'jpg', new Set(['My Photo.jpg'])), 'My Photo (2).jpg');
  assert.equal(savedName('../../x<y>.gif', 'gif', new Set()), 'x_y_.gif');
  assert.equal(savedName('', 'png', new Set()), 'image.png');
});

test('quick updates each start from the one before', async () => {
  const store = new Store(directory);
  await Promise.all([
    store.update((state) => { state.areas.editor.rotate = true; }),
    store.update((state) => { state.areas.editor.interval = 60; }),
  ]);
  assert.deepEqual(store.read().areas.editor, { images: [], current: 0, opacity: 0.4, fit: 'cover', rotate: true, interval: 60 });
});

test('renaming a saved image renames it in every area', async () => {
  const store = new Store(directory);
  const name = store.saveFile(Buffer.from('x'), 'sunset.png', 'png');
  await store.update((state) => { state.areas.editor.images.push({ saved: name }); state.areas.panel.images.push({ url: 'https://a/s.png', saved: name }); });
  assert.equal(await store.renameSaved(name, 'dusk'), 'dusk.png');
  assert.deepEqual(store.savedFiles().map((file) => file.name), ['dusk.png']);
  assert.deepEqual(store.read().areas.editor.images, [{ saved: 'dusk.png' }]);
  assert.deepEqual(store.read().areas.panel.images, [{ url: 'https://a/s.png', saved: 'dusk.png' }]);
});

test('deleting a saved image removes an upload and returns a saved URL to its URL', async () => {
  const store = new Store(directory);
  const name = store.saveFile(Buffer.from('x'), 'a.png', 'png');
  await store.update((state) => { state.areas.editor.images.push({ saved: name }, { url: 'https://a/a.png', saved: name }); });
  await store.deleteSaved(name);
  assert.deepEqual(store.savedFiles(), []);
  assert.deepEqual(store.read().areas.editor.images, [{ url: 'https://a/a.png' }]);
});

test('the 0.7.0 preview setting is imported once, and only into a new store', async () => {
  const store = new Store(directory);
  assert.equal(await store.importFrom({ sidebar: { urls: ['https://a/x.jpg'], rotate: true, interval: 60 }, nowhere: { urls: ['https://a/y.jpg'] } }), true);
  assert.deepEqual(store.read().areas.sidebar, { images: [{ url: 'https://a/x.jpg' }], current: 0, opacity: 0.4, fit: 'cover', rotate: true, interval: 60 });
  assert.equal(await store.importFrom({ editor: { urls: ['https://a/z.jpg'] } }), false);
  assert.deepEqual(store.read().areas.editor.images, []);
});
