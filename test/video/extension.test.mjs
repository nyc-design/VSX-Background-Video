import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { requireFromRepo, resetState, secrets, state } from '../support/fake-vscode.mjs';

const extension = requireFromRepo('extensions/background-video/src/extension.js');
// The Background Video extension's folder.
const repoRoot = new URL('../../extensions/background-video/', import.meta.url).pathname;

let root;
let extensionPath;
let workbench;
const playerDir = () => path.join(workbench, 'background-video');
const html = () => fs.readFileSync(path.join(workbench, 'workbench.html'), 'utf8');
const scriptVersion = () => html().match(/player\.js\?v=([^"]+)"/)?.[1];

// Replaces the extension's built player with these files, e.g. { 'player.js': '...' }.
function build(files) {
  const directory = path.join(extensionPath, 'dist', 'player');
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(directory, name), content);
}

function fakeContext(globalState = new Map()) {
  return {
    extensionPath,
    extensionUri: extensionPath,
    globalStorageUri: { fsPath: path.join(root, 'globalStorage') },
    subscriptions: [],
    secrets,
    globalState: {
      get: (key) => globalState.get(key),
      async update(key, value) {
        globalState.set(key, value);
      },
    },
  };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'background-video-'));
  extensionPath = path.join(root, 'extension');
  workbench = path.join(root, 'app', 'out', 'vs', 'code', 'browser', 'workbench');
  fs.mkdirSync(workbench, { recursive: true });
  fs.writeFileSync(path.join(workbench, 'workbench.html'), '<html><body></body></html>');
  resetState({ appRoot: path.join(root, 'app') });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

test('a rebuild with the same version replaces the player and its script URL', () => {
  build({ 'player.js': 'one', 'chunk-A.js': 'a' });
  assert.equal(extension.installPlayer(fakeContext()).changed, true);
  const first = scriptVersion();
  assert.match(first, /^[0-9a-f]{16}$/);
  assert.deepEqual(extension.installPlayer(fakeContext()), { changed: false, path: `background-video/player.js?v=${first}` });

  build({ 'player.js': 'two', 'chunk-A.js': 'a' });
  assert.equal(extension.installPlayer(fakeContext()).changed, true);
  assert.notEqual(scriptVersion(), first);
  assert.equal(fs.readFileSync(path.join(playerDir(), 'player.js'), 'utf8'), 'two');
  assert.equal(html().match(/background-video-start/g).length, 1);
});

test('the previous build\'s chunks stay one more round and older files go', () => {
  fs.mkdirSync(playerDir(), { recursive: true });
  for (const name of ['.version', 'state.json', 'chunk-OLD.js']) fs.writeFileSync(path.join(playerDir(), name), 'old');

  build({ 'player.js': 'one', 'chunk-ONE.js': '1' });
  extension.installPlayer(fakeContext());
  assert.deepEqual(fs.readdirSync(playerDir()).sort(), ['.build.json', 'chunk-ONE.js', 'player.js']);

  build({ 'player.js': 'two', 'chunk-TWO.js': '2' });
  extension.installPlayer(fakeContext());
  // A window still running build one may yet import chunk-ONE.js.
  assert.deepEqual(fs.readdirSync(playerDir()).sort(), ['.build.json', 'chunk-ONE.js', 'chunk-TWO.js', 'player.js']);

  build({ 'player.js': 'three', 'chunk-THREE.js': '3' });
  extension.installPlayer(fakeContext());
  assert.deepEqual(fs.readdirSync(playerDir()).sort(), ['.build.json', 'chunk-THREE.js', 'chunk-TWO.js', 'player.js']);
});

test('a typed user:password becomes a Basic header and leaves the URL', async () => {
  const library = { authorizationFor: async () => assert.fail('typed credentials win over the Library') };
  const request = await extension.playRequest('https://neil:p%40ss@dav.example.com/a.mkv', library);
  assert.deepEqual(request, {
    url: 'https://dav.example.com/a.mkv',
    authorization: `Basic ${Buffer.from('neil:p@ss').toString('base64')}`,
  });
});

test('other URLs get their Library credentials, and invalid ones fail without echoing them', async () => {
  const library = { authorizationFor: async (url) => `for ${url}` };
  assert.deepEqual(await extension.playRequest('https://dav.example.com/a.mkv', library), {
    url: 'https://dav.example.com/a.mkv',
    authorization: 'for https://dav.example.com/a.mkv',
  });
  assert.deepEqual(await extension.playRequest('', library), { url: '', authorization: '' });
  await assert.rejects(extension.playRequest('javascript:alert(1)', library), (error) => !error.message.includes('alert'));
  await assert.rejects(extension.playRequest('neil:secret@host/a.mkv', library), (error) => !error.message.includes('secret'));
});

test('Go to Time takes h:mm:ss, m:ss or seconds, and refuses anything else', () => {
  assert.equal(extension.parseTime('1:02:03'), 3723);
  assert.equal(extension.parseTime(' 2:03 '), 123);
  assert.equal(extension.parseTime('90.5'), 90.5);
  for (const text of ['', ' ', '1::2', '-5', 'abc', '1:2x']) assert.equal(extension.parseTime(text), undefined, JSON.stringify(text));
});

// A webview view whose pane script answers like src/pane.js would.
function fakeView({ delivered = true } = {}) {
  const posted = [];
  const view = {
    posted,
    webview: {
      cspSource: 'csp',
      asWebviewUri: (uri) => uri,
      onDidReceiveMessage(listener) {
        view.receive = listener;
      },
      postMessage(message) {
        posted.push(message);
        return Promise.resolve(delivered);
      },
    },
    onDidDispose(listener) {
      view.dispose = listener;
    },
  };
  return view;
}

function paneProvider() {
  const context = { ...fakeContext(), extensionPath: repoRoot, extensionUri: repoRoot };
  return extension.createPaneProvider(context, () => ({ get: () => undefined }), { open() {}, showStatus() {}, imageState: () => ({ failures: [] }) });
}

test('a relayed command waits for the pane\'s script and resolves when the pane has passed it on', async () => {
  const pane = paneProvider();
  const view = fakeView();
  pane.resolveWebviewView(view);
  const relayed = pane.relay('open', { url: 'https://dav.example.com/a.mkv', authorization: 'Basic x' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(view.posted.length, 0, 'nothing is posted before the pane says it is ready');

  await view.receive({ type: 'ready' });
  await new Promise((resolve) => setImmediate(resolve));
  const relay = view.posted.find((message) => message.type === 'relay');
  assert.equal(relay.action, 'open');
  await view.receive({ type: 'relayed', id: relay.id, ok: true });
  await relayed;
});

test('a command the page never got shows the pane\'s reason', async () => {
  const pane = paneProvider();
  const view = fakeView();
  pane.resolveWebviewView(view);
  await view.receive({ type: 'ready' });
  const relayed = pane.relay('togglePlay');
  await new Promise((resolve) => setImmediate(resolve));
  const relay = view.posted.find((message) => message.type === 'relay');
  await view.receive({ type: 'relayed', id: relay.id, ok: false, error: 'the player isn\'t running in this window.' });
  await assert.rejects(relayed, /isn't running/);
});

test('a message VS Code didn\'t deliver fails instead of waiting', async () => {
  const pane = paneProvider();
  const view = fakeView({ delivered: false });
  pane.resolveWebviewView(view);
  await view.receive({ type: 'ready' });
  await assert.rejects(pane.relay('togglePlay'), /didn't take the command/);
});

test('Remove Player from Editor stays removed after a reload until a video is opened', async () => {
  build({ 'player.js': 'one' });
  const remembered = new Map();
  extension.activate(fakeContext(remembered));
  assert.match(html(), /background-video-start/);

  await state.registered['backgroundVideo.uninstall']();
  assert.doesNotMatch(html(), /background-video-start/);
  assert.equal(fs.existsSync(playerDir()), false);

  // The next start, e.g. after the reload the message offers.
  resetState({ appRoot: state.appRoot });
  extension.activate(fakeContext(remembered));
  assert.doesNotMatch(html(), /background-video-start/);

  // Opening a video puts the player back and sends the request through the pane.
  fs.mkdirSync(path.join(extensionPath, 'media'), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'media', 'pane.html'), path.join(extensionPath, 'media', 'pane.html'));
  const view = fakeView();
  state.webviewProviders['backgroundVideo.pane'].resolveWebviewView(view);
  await view.receive({ type: 'ready' });
  const opened = state.registered['backgroundVideo.playUrl']('https://neil:secret@dav.example.com/a.mkv');
  await new Promise((resolve) => setImmediate(resolve));
  const relay = view.posted.find((message) => message.type === 'relay');
  assert.deepEqual(relay.value, { url: 'https://dav.example.com/a.mkv', authorization: `Basic ${Buffer.from('neil:secret').toString('base64')}` });
  await view.receive({ type: 'relayed', id: relay.id, ok: true });
  await opened;
  assert.deepEqual(state.errors, []);
  assert.match(html(), /background-video-start/);
  assert.equal(remembered.get('playerRemoved'), false);
  // The pane is told again, so it adds the restored player to the open page.
  assert.equal(view.posted.filter((message) => message.type === 'pageScript').length, 1);
});

test('the pane gets the player\'s path to add to the open page, and a reload is offered only when the page never answers', async () => {
  build({ 'player.js': 'one' });
  fs.mkdirSync(path.join(extensionPath, 'media'), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'media', 'pane.html'), path.join(extensionPath, 'media', 'pane.html'));
  extension.activate(fakeContext());
  assert.deepEqual(state.infos, []);
  const view = fakeView();
  state.webviewProviders['backgroundVideo.pane'].resolveWebviewView(view);
  await view.receive({ type: 'ready' });
  assert.deepEqual(view.posted.find((message) => message.type === 'pageScript'), { type: 'pageScript', path: `background-video/player.js?v=${scriptVersion()}` });

  await view.receive({ type: 'pageScript', added: true });
  assert.deepEqual(state.infos, []);
  // VS Code Web's webviews are cross-origin, so its pane can't reach the page. A page that already
  // runs the player answers the pane, and then nothing is offered.
  await view.receive({ type: 'pageScript', added: false });
  assert.deepEqual(state.infos, []);
  await view.receive({ type: 'pageSilent' });
  await view.receive({ type: 'pageSilent' });
  assert.equal(state.infos.length, 1);
  assert.match(state.infos[0][0], /Reload the window to start it/);
});

test('the terminal is only made transparent while See-through UI is on', async () => {
  build({ 'player.js': 'one' });
  state.config['workbench.colorTheme'] = 'Lunar Dark';
  const terminalColor = () => state.config['workbench.colorCustomizations']?.['[Lunar Dark]']?.['terminal.background'];
  extension.activate(fakeContext());
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(terminalColor(), '#00000000');
  await state.registered['backgroundVideo.toggleSeeThrough']();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(terminalColor(), undefined);
  await state.registered['backgroundVideo.toggleSeeThrough']();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(terminalColor(), '#00000000');
});

test('Toggle See-through UI and Show or Hide Video switch only the video\'s settings', async () => {
  build({ 'player.js': 'one' });
  fs.mkdirSync(path.join(extensionPath, 'media'), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'media', 'pane.html'), path.join(extensionPath, 'media', 'pane.html'));
  extension.activate(fakeContext());
  const view = fakeView();
  state.webviewProviders['backgroundVideo.pane'].resolveWebviewView(view);
  await view.receive({ type: 'ready' });

  await state.registered['backgroundVideo.toggleSeeThrough']();
  assert.equal(state.config['backgroundVideo.seeThrough'], false);
  await state.registered['backgroundVideo.toggleSeeThrough']();
  assert.equal(state.config['backgroundVideo.seeThrough'], true);
  await state.registered['backgroundVideo.toggleShow']();
  assert.equal(state.config['backgroundVideo.show'], false);
  await state.registered['backgroundVideo.toggleShow']();
  assert.equal(state.config['backgroundVideo.show'], true);
  // Background Video never calls Background Images.
  assert.ok(!state.executed.some((args) => String(args[0]).startsWith('backgroundImages.')));
});
