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

test('the desktop app\'s workbench.html is found in its own folder, and loads the script from beside it', () => {
  const desktopRoot = path.join(root, 'desktop');
  const folder = path.join(desktopRoot, 'out', 'vs', 'code', 'electron-browser', 'workbench');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'workbench.html'), '<html><body></body></html>');
  assert.equal(pageInstall.workbenchDir(desktopRoot), folder);
  const installed = pageInstall.installPageScript({ ...source('background-images', 'page.js', 'i'), appRoot: desktopRoot });
  assert.equal(fs.readFileSync(path.join(folder, 'background-images', 'page.js'), 'utf8'), 'i');
  // A server fills in its base URL; a file has none.
  assert.match(fs.readFileSync(path.join(folder, 'workbench.html'), 'utf8'), new RegExp(`<script type="module" src="\\./${installed.path.replace('?', '\\?')}"></script>`));
  pageInstall.installPageScript(source('background-images', 'page.js', 'i'));
  assert.match(html(), /src="\{\{WORKBENCH_WEB_BASE_URL\}\}\/out\/vs\/code\/browser\/workbench\/background-images\/page\.js\?v=/);
});

test('a Trusted Types policy joins the desktop app\'s list once, leaves with the script, and a page without a list is left alone', () => {
  const csp = '<meta http-equiv="Content-Security-Policy" content="\n\t\t\t\trequire-trusted-types-for\n\t\t\t\t\t\'script\'\n\t\t\t\t;\n\t\t\t\ttrusted-types\n\t\t\t\t\tamdLoader\n\t\t\t\t\tdefaultWorkerFactory\n\t\t\t\t;\n\t\t"/>';
  const original = `<html><head>${csp}</head><body></body></html>`;
  fs.writeFileSync(htmlFile(), original);
  const video = { ...source('background-video', 'player.js', 'v'), trustedTypesPolicy: 'backgroundVideo' };
  assert.equal(pageInstall.installPageScript(video).changed, true);
  assert.match(html(), /trusted-types\s+amdLoader\s+defaultWorkerFactory\s+backgroundVideo\s+;/);
  assert.match(html(), /require-trusted-types-for\s+'script'\s+;/);
  assert.equal(pageInstall.installPageScript(video).changed, false);
  pageInstall.uninstallPageScript(video);
  assert.equal(html(), original);

  // code-server and VS Code Web send no such list.
  fs.writeFileSync(htmlFile(), '<html><body></body></html>');
  pageInstall.installPageScript(video);
  assert.doesNotMatch(html(), /backgroundVideo/);
});
