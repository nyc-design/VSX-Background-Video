import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { requireFromRepo, resetState, state } from '../support/fake-vscode.mjs';

const extension = requireFromRepo('extensions/background-particles/src/extension.js');
const { DEFAULTS } = requireFromRepo('extensions/background-particles/src/common.js');
const repoRoot = new URL('../../extensions/background-particles/', import.meta.url).pathname;

let root;
let context;
const workbenchDir = () => path.join(root, 'app', 'out', 'vs', 'code', 'browser', 'workbench');
const configFile = (name) => path.join(workbenchDir(), 'background-particles-config', `${name}.json`);
const readConfigFile = (name) => JSON.parse(fs.readFileSync(configFile(name), 'utf8'));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'background-particles-extension-'));
  const extensionPath = path.join(root, 'extension');
  fs.mkdirSync(path.join(extensionPath, 'dist', 'page'), { recursive: true });
  fs.writeFileSync(path.join(extensionPath, 'dist', 'page', 'page.js'), '');
  fs.mkdirSync(path.join(extensionPath, 'media'), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'media', 'pane.html'), path.join(extensionPath, 'media', 'pane.html'));
  fs.mkdirSync(workbenchDir(), { recursive: true });
  fs.writeFileSync(path.join(workbenchDir(), 'workbench.html'), '<html></html>');
  resetState({ appRoot: path.join(root, 'app') });
  const globalState = new Map();
  context = {
    extensionPath,
    extensionUri: extensionPath,
    subscriptions: [],
    globalState: { get: (key) => globalState.get(key), update: async (key, value) => { globalState.set(key, value); } },
  };
});
afterEach(() => {
  for (const subscription of context.subscriptions) subscription.dispose();
  fs.rmSync(root, { recursive: true, force: true });
});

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
  state.webviewProviders['backgroundParticles.pane'].resolveWebviewView({
    webview: { cspSource: 'csp', asWebviewUri: (uri) => uri, onDidReceiveMessage(listener) { pane.send = listener; }, postMessage: async (message) => pane.posted.push(message) },
    onDidDispose() {},
  });
  await pane.send({ type: 'ready' });
  pane.lastConfig = () => pane.posted.findLast((message) => message.type === 'state')?.config;
  await eventually(() => pane.lastConfig());
  return pane;
}

test('activation installs the page script and writes the window\'s settings for the page', async () => {
  state.config['backgroundParticles.effect'] = 'snow';
  state.config['backgroundParticles.amount'] = 12;
  extension.activate(context);
  await eventually(() => fs.existsSync(configFile('default')));
  assert.deepEqual(readConfigFile('default'), { ...DEFAULTS, effect: 'snow', amount: 3 });
  assert.match(fs.readFileSync(path.join(workbenchDir(), 'workbench.html'), 'utf8'), /background-particles\/page\.js\?v=/);
  assert.deepEqual(state.executed.find((args) => args[0] === 'setContext'), ['setContext', 'backgroundParticles.enabled', true]);
});

test('a window on a folder writes its own file, named by the folder\'s key', async () => {
  state.workspaceFolders = [{ uri: { path: '/workspaces/app', scheme: 'file' } }];
  extension.activate(context);
  const key = Buffer.from('/workspaces/app').toString('base64url');
  await eventually(() => fs.existsSync(configFile(key)));
  assert.deepEqual(readConfigFile(key), DEFAULTS);
});

test('a pane control writes the user setting, and the new settings go back to the pane for the page', async () => {
  const pane = await activateWithPane();
  assert.equal(pane.posted.find((message) => message.type === 'pageScript').path.startsWith('background-particles/page.js?v='), true);
  await pane.send({ type: 'setting', key: 'mouse', value: 'grab' });
  assert.equal(state.config['backgroundParticles.mouse'], 'grab');
  assert.equal(pane.lastConfig().mouse, 'grab');
  assert.equal(readConfigFile('default').mouse, 'grab');
  // Only the extension's own settings can be written from the pane.
  await pane.send({ type: 'setting', key: 'workbench.colorTheme', value: 'x' });
  assert.equal(state.config['backgroundParticles.workbench.colorTheme'], undefined);
});

test('Show or Hide Particles opens the pane this window never loaded, so the change reaches its page', async () => {
  extension.activate(context);
  await state.registered['backgroundParticles.toggle']();
  assert.equal(state.config['backgroundParticles.show'], false);
  assert.ok(state.executed.some((args) => args[0] === 'backgroundParticles.pane.focus'));
  assert.deepEqual(state.executed.findLast((args) => args[0] === 'setContext'), ['setContext', 'backgroundParticles.enabled', false]);
});

// Gives the context an opened folder, whose editor storage holds the workspace's own look.
function openFolder() {
  state.workspaceFolders = [{ uri: { path: '/workspaces/app', scheme: 'file' } }];
  context.storageUri = { fsPath: path.join(root, 'workspace-storage') };
  const workspaceState = new Map();
  context.workspaceState = { get: (key) => workspaceState.get(key), update: async (key, value) => { workspaceState.set(key, value); } };
  return Buffer.from('/workspaces/app').toString('base64url');
}

test('a workspace\'s own look starts as the defaults, changes without touching them, and keeps itself while off', async () => {
  const key = openFolder();
  state.config['backgroundParticles.effect'] = 'stars';
  const pane = await activateWithPane();
  assert.equal(pane.posted.findLast((message) => message.type === 'state').workspace, true);
  await pane.send({ type: 'own', value: true });
  assert.equal(pane.posted.findLast((message) => message.type === 'state').own, true);
  assert.equal(pane.lastConfig().effect, 'stars');

  await pane.send({ type: 'setting', key: 'effect', value: 'snow' });
  await pane.send({ type: 'setting', key: 'show', value: false });
  assert.equal(state.config['backgroundParticles.effect'], 'stars');
  assert.equal(state.config['backgroundParticles.show'], false, 'Show stays the same in every window');
  assert.equal(readConfigFile(key).effect, 'snow');

  await pane.send({ type: 'own', value: false });
  assert.equal(readConfigFile(key).effect, 'stars');
  await pane.send({ type: 'own', value: true });
  assert.equal(readConfigFile(key).effect, 'snow');

  // Reset asks first, then starts the workspace's look over from the defaults.
  state.warningChoice = 'Reset';
  await pane.send({ type: 'resetOwn' });
  assert.equal(state.warnings.length, 1);
  assert.equal(readConfigFile(key).effect, 'stars');
});

test('a window with no folder can\'t have its own look', async () => {
  const pane = await activateWithPane();
  assert.equal(pane.posted.findLast((message) => message.type === 'state').workspace, false);
  await pane.send({ type: 'own', value: true });
  assert.equal(pane.posted.findLast((message) => message.type === 'state').own, false);
  await pane.send({ type: 'setting', key: 'effect', value: 'snow' });
  assert.equal(state.config['backgroundParticles.effect'], 'snow');
});

test('Remove from Editor takes out the script and its files, and the next change puts them back', async () => {
  const pane = await activateWithPane();
  await state.registered['backgroundParticles.uninstall']();
  assert.doesNotMatch(fs.readFileSync(path.join(workbenchDir(), 'workbench.html'), 'utf8'), /background-particles/);
  assert.equal(fs.existsSync(path.join(workbenchDir(), 'background-particles-config')), false);
  await pane.send({ type: 'setting', key: 'effect', value: 'stars' });
  assert.match(fs.readFileSync(path.join(workbenchDir(), 'workbench.html'), 'utf8'), /background-particles\/page\.js/);
  assert.equal(readConfigFile('default').effect, 'stars');
});
