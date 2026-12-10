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
  const terminal = watchTerminalClear((action) => action(), () => wanted);
  await new Promise(setImmediate);
  assert.equal(customizations()['[Light+]']['terminal.background'], '#ffffff00');

  // Remove from Editor, or turning See-through UI off, takes the color out again.
  wanted = false;
  await terminal.update();
  assert.deepEqual(customizations(), { 'editor.lineHighlightBackground': '#1073cf2d' });
  wanted = true;
  await terminal.update();
  assert.equal(customizations()['[Light+]']['terminal.background'], '#ffffff00');
});

test('an extension whose See-through UI is off at start sets no color and takes none away', async () => {
  // The other extension may be using the color, and every window that opens starts this one again.
  state.config['workbench.colorCustomizations'] = { '[Lunar Dark]': { 'terminal.background': '#00000000', 'tab.border': '#ff0000' } };
  const terminal = watchTerminalClear((action) => action(), () => false);
  await new Promise(setImmediate);
  await terminal.update();
  assert.deepEqual(customizations(), { '[Lunar Dark]': { 'terminal.background': '#00000000', 'tab.border': '#ff0000' } });

  state.config['workbench.colorCustomizations'] = { 'tab.border': '#ff0000' };
  watchTerminalClear((action) => action(), () => false);
  await new Promise(setImmediate);
  assert.deepEqual(customizations(), { 'tab.border': '#ff0000' });
});

test('when the other extension lets go of the terminal color, the one still in use keeps it', async () => {
  let videoWanted = true;
  const video = watchTerminalClear((action) => action(), () => videoWanted);
  watchTerminalClear((action) => action(), () => true);
  await new Promise(setImmediate);
  // Background Video's Remove from Editor.
  videoWanted = false;
  await video.update();
  await new Promise(setImmediate);
  assert.equal(customizations()['[Lunar Dark]']['terminal.background'], '#00000000');
});

test('a terminal background the user chose is left alone', async () => {
  state.config['workbench.colorCustomizations'] = { '[Lunar Dark]': { 'terminal.background': '#101010' } };
  await keepTerminalClear();
  await releaseTerminalClear();
  assert.deepEqual(customizations(), { '[Lunar Dark]': { 'terminal.background': '#101010' } });
});

test('a theme picked in the theme picker gets the color once the setting names it', async () => {
  watchTerminalClear((action) => action(), () => true);
  await new Promise(setImmediate);
  // The picker shows the theme first: the theme event fires while workbench.colorTheme still names the old one.
  for (const listener of state.themeListeners) listener({ kind: 2 });
  await new Promise(setImmediate);
  assert.deepEqual(Object.keys(customizations()).filter((key) => key.startsWith('[')), ['[Lunar Dark]']);
  // Enter saves the setting, and no second theme event follows.
  state.config['workbench.colorTheme'] = 'Solarized Moon';
  for (const listener of state.configListeners) listener({ affectsConfiguration: (section) => section === 'workbench.colorTheme' });
  await new Promise(setImmediate);
  assert.equal(customizations()['[Solarized Moon]']['terminal.background'], '#00000000');
});
