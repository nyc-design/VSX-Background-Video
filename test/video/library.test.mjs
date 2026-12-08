import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { requireFromRepo, resetState, secrets, state } from '../support/fake-vscode.mjs';

const { Library, sourceFor, sourceUrlProblem } = requireFromRepo('extensions/background-video/src/library.js');

const MEDIA = { name: 'dav.example.com', url: 'https://dav.example.com/media', username: 'neil' };
const MEDIA_KEY = 'webdav:neil@https://dav.example.com/media';

let storage;
let library;
const libraryFile = () => path.join(storage, 'library.json');
const saved = () => JSON.parse(fs.readFileSync(libraryFile(), 'utf8')).sources;
// Writes library.json as another workspace would, e.g. [{ ...MEDIA, password: 'good' }].
const writeSaved = (sources) => fs.writeFileSync(libraryFile(), JSON.stringify({ sources }));
const newLibrary = () => new Library({ secrets, globalStorageUri: { fsPath: storage } });
beforeEach(() => {
  resetState();
  storage = fs.mkdtempSync(path.join(os.tmpdir(), 'library-'));
  library = newLibrary();
});
afterEach(() => fs.rmSync(storage, { recursive: true, force: true }));

test('sourceFor matches only the same origin and a folder under the source path', () => {
  const sources = [MEDIA];
  assert.equal(sourceFor(sources, 'https://dav.example.com/media/films/a.mkv'), MEDIA);
  assert.equal(sourceFor(sources, 'https://dav.example.com/media'), MEDIA);
  // A plain prefix test matched each of these and sent them the password.
  assert.equal(sourceFor(sources, 'https://dav.example.com.evil.net/media/a.mkv'), undefined);
  assert.equal(sourceFor(sources, 'https://dav.example.com/media-other/a.mkv'), undefined);
  assert.equal(sourceFor(sources, 'http://dav.example.com/media/a.mkv'), undefined);
  assert.equal(sourceFor(sources, 'https://dav.example.com:8443/media/a.mkv'), undefined);
  assert.equal(sourceFor(sources, 'not a url'), undefined);
});

test('sourceFor prefers the most specific source', () => {
  const root = { name: 'root', url: 'https://dav.example.com/' };
  const films = { name: 'films', url: 'https://dav.example.com/media/films/' };
  assert.equal(sourceFor([root, films], 'https://dav.example.com/media/films/a.mkv'), films);
  assert.equal(sourceFor([films, root], 'https://dav.example.com/music/a.mkv'), root);
});

test('authorizationFor sends a source\'s credentials only to that source', async () => {
  writeSaved([{ ...MEDIA, password: 'secret' }]);
  const expected = `Basic ${Buffer.from('neil:secret').toString('base64')}`;
  assert.equal(await library.authorizationFor('https://dav.example.com/media/a.mkv'), expected);
  assert.equal(await library.authorizationFor('https://dav.example.com.evil.net/media/a.mkv'), '');
});

test('sourceUrlProblem asks for credentials separately', () => {
  assert.equal(sourceUrlProblem('https://dav.example.com/media/'), undefined);
  assert.match(sourceUrlProblem('https://neil:secret@dav.example.com/media/'), /user name and password/);
  assert.match(sourceUrlProblem('ftp://dav.example.com/'), /http\(s\)/);
  assert.match(sourceUrlProblem('dav.example.com'), /http\(s\)/);
});

test('a source is saved with its password in library.json, readable only by its owner', async () => {
  state.inputs = [MEDIA.url, 'neil', 'good'];
  await library.addSource();
  assert.deepEqual(saved(), [{ name: 'dav.example.com', url: MEDIA.url, username: 'neil', password: 'good' }]);
  assert.equal(fs.statSync(libraryFile()).mode & 0o777, 0o600);
  // The tree gets the source without its password.
  assert.deepEqual(library.sources(), [MEDIA]);
  // Another workspace reads the same folder.
  assert.equal(await newLibrary().authorizationFor(`${MEDIA.url}/a.mkv`), `Basic ${Buffer.from('neil:good').toString('base64')}`);
  assert.deepEqual(state.secrets, new Map());
});

test('a password the user backs out of leaves the saved one in place', async () => {
  writeSaved([{ ...MEDIA, password: 'good' }]);
  state.inputs = [MEDIA.url, 'neil', 'wrong'];
  state.listingFails = true;
  state.warningChoice = undefined;

  await library.addSource();

  assert.equal(state.warnings.length, 1);
  assert.deepEqual(saved(), [{ ...MEDIA, password: 'good' }]);
  // The listing tried the new password first.
  assert.deepEqual(state.listings[0].credentials, { username: 'neil', password: 'wrong' });
});

test('Add Anyway replaces the source, its user and its password', async () => {
  writeSaved([{ ...MEDIA, password: 'good' }]);
  state.inputs = [MEDIA.url, 'other', 'new'];
  state.listingFails = true;
  state.warningChoice = 'Add Anyway';

  await library.addSource();

  assert.deepEqual(saved(), [{ ...MEDIA, username: 'other', password: 'new' }]);
});

test('an empty password replaces the saved one instead of keeping it', async () => {
  writeSaved([{ ...MEDIA, password: 'old' }]);
  state.inputs = [MEDIA.url, 'neil', ''];

  await library.addSource();

  assert.deepEqual(saved(), [MEDIA]);
  assert.deepEqual(state.listings[0].credentials, { username: 'neil', password: '' });
});

test('Remove Source drops the source and its password', async () => {
  const other = { name: 'other', url: 'https://other.example.com/' };
  writeSaved([{ ...MEDIA, password: 'good' }, other]);
  await library.removeSource({ source: MEDIA });
  assert.deepEqual(saved(), [other]);
});

test('sources in settings from earlier versions move into library.json with their passwords', async () => {
  const other = { name: 'other', url: 'https://other.example.com/' };
  state.config['backgroundVideo.webdavSources'] = [MEDIA, other];
  state.secrets.set(MEDIA_KEY, 'secret');
  // Another workspace moved MEDIA already, with a newer password, which stays.
  writeSaved([{ ...MEDIA, password: 'newer' }]);

  await library.importSettings();

  assert.deepEqual(saved(), [{ ...MEDIA, password: 'newer' }, other]);
  assert.equal(state.config['backgroundVideo.webdavSources'], undefined);
  assert.equal(state.secrets.has(MEDIA_KEY), false);

  state.config['backgroundVideo.webdavSources'] = [MEDIA];
  state.secrets.set(MEDIA_KEY, 'secret');
  fs.rmSync(libraryFile());
  await library.importSettings();
  assert.deepEqual(saved(), [{ ...MEDIA, password: 'secret' }]);
});

test('a change another workspace makes to library.json refreshes the tree', async () => {
  let refreshed = 0;
  library.onDidChangeTreeData(() => { refreshed += 1; });
  const watcher = library.watch();
  try {
    writeSaved([MEDIA]);
    for (let waited = 0; waited < 2000 && !refreshed; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(refreshed > 0);
  } finally {
    watcher.dispose();
  }
});
