import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pageInstall = require('../../shared/host/page-install.js');

let root;
let appRoot;
const htmlFile = () => path.join(pageInstall.workbenchDir(appRoot), 'workbench.html');
const html = () => fs.readFileSync(htmlFile(), 'utf8');
function source(folder, entry, content) {
  const directory = path.join(root, 'dist', folder);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, entry), content);
  return { appRoot, source: directory, folder, entry };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'page-install-'));
  appRoot = path.join(root, 'app');
  fs.mkdirSync(pageInstall.workbenchDir(appRoot), { recursive: true });
  fs.writeFileSync(htmlFile(), '<html><body></body></html>');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

test('two extensions installing in turn leave each other\'s blocks alone, so nothing changes the second time', () => {
  const video = source('background-video', 'player.js', 'v');
  const images = source('background-images', 'page.js', 'i');
  assert.equal(pageInstall.installPageScript(images).changed, true);
  assert.equal(pageInstall.installPageScript(video).changed, true);
  const both = html();
  // Activation order differs from load to load; either order changes nothing now.
  assert.equal(pageInstall.installPageScript(video).changed, false);
  assert.equal(pageInstall.installPageScript(images).changed, false);
  assert.equal(html(), both);
});

test('a new build replaces its block where it is', () => {
  const images = source('background-images', 'page.js', 'one');
  pageInstall.installPageScript(images);
  pageInstall.installPageScript(source('background-video', 'player.js', 'v'));
  const order = () => [...html().matchAll(/<!-- (background-[a-z]+)-start -->/g)].map((match) => match[1]);
  assert.deepEqual(order(), ['background-images', 'background-video']);
  assert.equal(pageInstall.installPageScript(source('background-images', 'page.js', 'two')).changed, true);
  assert.deepEqual(order(), ['background-images', 'background-video']);
});

test('a block dropped by another writer\'s stale copy is written again', () => {
  const video = source('background-video', 'player.js', 'v');
  const stale = html();
  // Another process saves the file it read before this one's write, as it renames over it.
  const rename = fs.renameSync;
  let raced = false;
  fs.renameSync = (from, to) => {
    rename(from, to);
    if (!raced && to === htmlFile()) {
      raced = true;
      fs.writeFileSync(to, stale);
    }
  };
  try {
    assert.equal(pageInstall.installPageScript(video).changed, true);
  } finally {
    fs.renameSync = rename;
  }
  assert.ok(raced);
  assert.match(html(), /background-video-start/);
});
