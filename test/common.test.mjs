import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROTATION_STOPS, createWakeup, formatInterval, formatTime, isChildFrame, rotationStopIndex, withoutCredentials } from '../src/common.js';
import { matchesShortcut, parseShortcut } from '../src/shortcuts.js';
import { seeThroughDeclarations, uncoveredPartRules } from '../src/see-through.js';

test('formatTime shows hours only when there are some', () => {
  assert.equal(formatTime(125), '2:05');
  assert.equal(formatTime(3725), '1:02:05');
  assert.equal(formatTime(NaN), '0:00');
  assert.equal(formatTime(-3), '0:00');
});

test('withoutCredentials strips user:password and leaves other text alone', () => {
  assert.equal(withoutCredentials('https://neil:secret@dav.example.com/a.mkv'), 'https://dav.example.com/a.mkv');
  assert.equal(withoutCredentials('not a url'), 'not a url');
  assert.equal(withoutCredentials(undefined), '');
});

test('a wakeup resolves every waiter at the next notify, and only then', async () => {
  const wakeup = createWakeup();
  const woken = [];
  wakeup.wait().then(() => woken.push('a'));
  wakeup.wait().then(() => woken.push('b'));
  await Promise.resolve();
  assert.deepEqual(woken, []);
  wakeup.notify();
  await Promise.resolve();
  assert.deepEqual(woken, ['a', 'b']);
});

test('isChildFrame finds a frame among its parent\'s frames', () => {
  const child = {};
  assert.equal(isChildFrame({ length: 2, 0: {}, 1: child }, child), true);
  assert.equal(isChildFrame({ length: 1, 0: {} }, child), false);
  assert.equal(isChildFrame(null, child), false);
});

test('shortcuts match the physical key and exactly the modifiers named', () => {
  const key = (code, modifiers = {}) => ({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...modifiers });
  const togglePlay = parseShortcut('Ctrl+Alt+P');
  assert.equal(matchesShortcut(key('KeyP', { ctrlKey: true, altKey: true }), togglePlay), true);
  assert.equal(matchesShortcut(key('KeyP', { ctrlKey: true, altKey: true, shiftKey: true }), togglePlay), false);
  assert.equal(matchesShortcut(key('Period', { ctrlKey: true, altKey: true }), parseShortcut('ctrl + option + .')), true);
  assert.equal(matchesShortcut(key('ArrowRight', { metaKey: true }), parseShortcut('Cmd+Right')), true);
  assert.equal(matchesShortcut(key('Digit5', { shiftKey: true }), parseShortcut('Shift+5')), true);
  assert.equal(parseShortcut(''), null);
  assert.equal(parseShortcut(undefined), null);
});

test('see-through clears the shell, keeps overlays at 60% and leaves other colors alone', () => {
  const css = seeThroughDeclarations([
    ['--vscode-editor-background', '#1e1e1e'],
    ['--vscode-menu-background', '#252526'],
    ['--vscode-editor-foreground', '#d4d4d4'],
    ['--vscode-tab-activeBackground', '#000000'],
  ]);
  assert.match(css, /--vscode-editor-background: transparent !important;/);
  assert.match(css, /--vscode-menu-background: color-mix\(in srgb, #252526 60%, transparent\) !important;/);
  assert.doesNotMatch(css, /--vscode-editor-foreground/);
  // Fixed colors replace the theme's, once.
  assert.equal(css.match(/--vscode-tab-activeBackground:/g).length, 1);
  assert.match(css, /--vscode-tab-activeBackground: #ffffff14 !important;/);
});

test('rotation intervals read naturally and the slider snaps to the nearest stop', () => {
  assert.deepEqual([10, 120, 900, 3600].map(formatInterval), ['10 s', '2 min', '15 min', '1 h']);
  assert.equal(ROTATION_STOPS[rotationStopIndex(290)], 300);
  assert.equal(ROTATION_STOPS[rotationStopIndex(5)], 10);
  assert.equal(ROTATION_STOPS[rotationStopIndex(99999)], 3600);
});

const THEME = [
  ['--vscode-editor-background', '#1e1e1e'],
  ['--vscode-sideBar-background', '#252526'],
  ['--vscode-panel-background', '#1f1f1f'],
];

test('parts with no picture under them keep the theme\'s color', () => {
  const rules = uncoveredPartRules(THEME, new Set(['sidebar']));
  assert.match(rules, /\.part\.editor \{[^}]* background-color: #1e1e1e !important; \}/);
  assert.match(rules, /\.part\.auxiliarybar \{[^}]* background-color: #252526 !important; \}/);
  // VS Code paints a floating panel from --vscode-panel-background, so the part gets the theme's value back.
  assert.match(rules, /\.part\.panel \{[^}]*--vscode-panel-background: #1f1f1f !important;[^}]* background-color: #1f1f1f !important; \}/);
  assert.doesNotMatch(rules, /\.part\.sidebar /);
});

test('a full-window picture leaves every part see-through', () => {
  assert.equal(uncoveredPartRules(THEME, new Set(['fullscreen', 'editor'])), '');
});
