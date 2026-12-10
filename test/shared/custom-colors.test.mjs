import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { requireFromRepo, resetState, state } from '../support/fake-vscode.mjs';
import { seeThroughRules } from '../../shared/page/see-through.js';
import { pathKey, windowKey as pageWindowKey } from '../../shared/page/window-key.js';

const { customColorKeys, scopeMatches, watchCustomColors, windowKey } = requireFromRepo('shared/host/custom-colors.js');

let directory;
beforeEach(() => {
  resetState({ config: { 'workbench.colorTheme': 'Lunar Dark' }, workspaceFolders: [{ uri: { path: '/workspaces/my app/', scheme: 'vscode-remote' } }] });
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'custom-colors-'));
});
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

test('the host and the page name a window\'s file the same way, from its folder', () => {
  const key = windowKey();
  assert.equal(pageWindowKey('?folder=/workspaces/my%20app'), key);
  assert.equal(pageWindowKey('?folder=vscode-remote%3A%2F%2Flocalhost%3A8080%2Fworkspaces%2Fmy%2520app%2F'), key);
  assert.equal(pageWindowKey('?ew=true'), null);
  state.workspaceFile = { path: '/workspaces/both.code-workspace', scheme: 'vscode-remote' };
  assert.equal(pageWindowKey('?workspace=/workspaces/both.code-workspace'), windowKey());
  // The desktop app's page has no such address; it takes the path from the window's configuration.
  assert.equal(pathKey('/workspaces/both.code-workspace'), windowKey());
  assert.equal(pathKey('/workspaces/my app/'), key);
});

test('theme scopes match by name and by wildcard', () => {
  assert.ok(scopeMatches('[Lunar Dark]', 'Lunar Dark'));
  assert.ok(scopeMatches('[*Dark*]', 'Lunar Dark'));
  assert.ok(scopeMatches('[Light+][Lunar Dark]', 'Lunar Dark'));
  assert.ok(!scopeMatches('[Lunar]', 'Lunar Dark'));
  assert.ok(!scopeMatches('[Light+]', 'Lunar Dark'));
});

test('Themetree\'s per-branch colors and the current theme\'s scoped ones are written for the page', async () => {
  state.config['workbench.colorCustomizations'] = {
    'statusBar.background': '#1d4e89',
    'titleBar.activeBackground': '#1d4e89',
    '[Lunar Dark]': { 'terminal.background': '#00000000' },
    '[Light+]': { 'editor.background': '#ffffff' },
  };
  assert.deepEqual(customColorKeys(), ['statusBar.background', 'terminal.background', 'titleBar.activeBackground']);
  const watcher = watchCustomColors(directory, () => true, (action) => action());
  await new Promise(setImmediate);
  const file = path.join(directory, `${windowKey()}.json`);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), customColorKeys());

  // Themetree switches back to main and clears its colors.
  state.config['workbench.colorCustomizations'] = {};
  for (const listener of state.configListeners) listener({ affectsConfiguration: (section) => section === 'workbench.colorCustomizations' });
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), []);
  watcher.dispose();
});

const THEME = [
  ['--vscode-statusBar-background', '#1d4e89'],
  ['--vscode-sideBar-background', '#252526'],
  ['--vscode-editor-lineHighlightBackground', '#1d4e8933'],
];

test('see-through keeps the strips, borders and current line the user\'s settings color', () => {
  const plain = seeThroughRules(THEME, new Set(['fullscreen']), 'video');
  assert.match(plain, /--vscode-statusBar-background: transparent !important;/);
  assert.match(plain, /--vscode-sideBar-border: #ffffff26 !important;/);
  assert.match(plain, /\.current-line \{ background-color: #ffffff12 !important; \}/);

  const custom = ['statusBar.background', 'sideBar.border', 'editor.lineHighlightBackground', 'sideBar.background'];
  const rules = seeThroughRules(THEME, new Set(['fullscreen']), 'video', custom);
  assert.doesNotMatch(rules, /--vscode-statusBar-background:/);
  assert.match(rules, /\.monaco-workbench \.part\.statusbar \{ background-color: var\(--vscode-statusBar-background\) !important; \}/);
  assert.doesNotMatch(rules, /--vscode-sideBar-border:/);
  assert.doesNotMatch(rules, /--vscode-editor-lineHighlightBackground:/);
  assert.doesNotMatch(rules, /\.current-line \{/);
  // A custom side bar color is a surface the pictures sit behind, so it is still cleared.
  assert.match(rules, /--vscode-sideBar-background: transparent !important;/);
  assert.doesNotMatch(rules, /\.part\.sidebar \{ background-color: var/);
});
