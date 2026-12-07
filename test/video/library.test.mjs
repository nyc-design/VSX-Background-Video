import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { requireFromRepo, resetState, secrets, state } from '../support/fake-vscode.mjs';

const { Library, sourceFor, sourceUrlProblem } = requireFromRepo('extensions/background-video/src/library.js');

const MEDIA = { name: 'dav.example.com', url: 'https://dav.example.com/media', username: 'neil' };
const MEDIA_KEY = 'webdav:neil@https://dav.example.com/media';

let library;
beforeEach(() => {
  resetState();
  library = new Library({ secrets });
});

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
  state.config['backgroundVideo.webdavSources'] = [MEDIA];
  state.secrets.set(MEDIA_KEY, 'secret');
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

test('a password the user backs out of leaves the saved one in place', async () => {
  state.config['backgroundVideo.webdavSources'] = [MEDIA];
  state.secrets.set(MEDIA_KEY, 'good');
  state.inputs = [MEDIA.url, 'neil', 'wrong'];
  state.listingFails = true;
  state.warningChoice = undefined;

  await library.addSource();

  assert.equal(state.warnings.length, 1);
  assert.equal(state.secrets.get(MEDIA_KEY), 'good');
  assert.deepEqual(state.config['backgroundVideo.webdavSources'], [MEDIA]);
  // The listing tried the new password from memory.
  assert.deepEqual(state.listings[0].credentials, { username: 'neil', password: 'wrong' });
});

test('Add Anyway keeps the new password and drops the old user\'s', async () => {
  state.config['backgroundVideo.webdavSources'] = [MEDIA];
  state.secrets.set(MEDIA_KEY, 'good');
  state.inputs = [MEDIA.url, 'other', 'new'];
  state.listingFails = true;
  state.warningChoice = 'Add Anyway';

  await library.addSource();

  assert.equal(state.secrets.get('webdav:other@https://dav.example.com/media'), 'new');
  assert.equal(state.secrets.has(MEDIA_KEY), false);
  assert.deepEqual(state.config['backgroundVideo.webdavSources'].map((source) => source.username), ['other']);
});

test('a settings write that fails leaves the saved password in place', async () => {
  state.config['backgroundVideo.webdavSources'] = [MEDIA];
  state.secrets.set(MEDIA_KEY, 'good');
  state.inputs = [MEDIA.url, 'neil', 'new'];
  state.failConfigUpdate = true;

  await assert.rejects(library.addSource(), /Unable to write/);
  assert.equal(state.secrets.get(MEDIA_KEY), 'good');
});

test('an empty password replaces the saved one instead of keeping it', async () => {
  state.config['backgroundVideo.webdavSources'] = [MEDIA];
  state.secrets.set(MEDIA_KEY, 'old');
  state.inputs = [MEDIA.url, 'neil', ''];

  await library.addSource();

  assert.equal(state.secrets.has(MEDIA_KEY), false);
  assert.deepEqual(state.listings[0].credentials, { username: 'neil', password: '' });
});
