import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { requireFromRepo, resetState, state } from '../support/fake-vscode.mjs';

const { keepTerminalClear, releaseTerminalClear, watchTerminalClear } = requireFromRepo('shared/host/terminal-clear.js');
const customizations = () => state.config['workbench.colorCustomizations'];

beforeEach(() => resetState({ config: { 'workbench.colorTheme': 'Lunar Dark', 'workbench.colorCustomizations': { 'editor.lineHighlightBackground': '#1073cf2d' } } }));

test('the current theme gets a transparent terminal background, and the user\'s colors stay', async () => {
  await keepTerminalClear();
  assert.deepEqual(customizations(), { 'editor.lineHighlightBackground': '#1073cf2d', '[Lunar Dark]': { 'terminal.background': '#00000000' } });

  // A light theme keys against white, so xterm's contrast check still sees a light background.
  state.config['workbench.colorTheme'] = 'Light+';
  state.themeKind = 1;
  let wanted = true;
  watchTerminalClear((action) => action(), () => wanted);
  await new Promise(setImmediate);
  assert.equal(customizations()['[Light+]']['terminal.background'], '#ffffff00');

  // Remove from Editor marks the extension removed first, so its watcher doesn't add the color back.
  wanted = false;
  await releaseTerminalClear();
  assert.deepEqual(customizations(), { 'editor.lineHighlightBackground': '#1073cf2d' });
});

test('when the other extension is removed from the editor, the one still in use keeps the terminal clear', async () => {
  let videoWanted = true;
  watchTerminalClear((action) => action(), () => videoWanted);
  watchTerminalClear((action) => action(), () => true);
  await new Promise(setImmediate);
  // Background Video's Remove from Editor.
  videoWanted = false;
  await releaseTerminalClear();
  await new Promise(setImmediate);
  assert.equal(customizations()['[Lunar Dark]']['terminal.background'], '#00000000');
});

test('a terminal background the user chose is left alone', async () => {
  state.config['workbench.colorCustomizations'] = { '[Lunar Dark]': { 'terminal.background': '#101010' } };
  await keepTerminalClear();
  await releaseTerminalClear();
  assert.deepEqual(customizations(), { '[Lunar Dark]': { 'terminal.background': '#101010' } });
});
