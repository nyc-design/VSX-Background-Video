import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seeThroughDeclarations, seeThroughRules } from '../../shared/page/see-through.js';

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

const THEME = [
  ['--vscode-editor-background', '#1e1e1e'],
  ['--vscode-sideBar-background', '#252526'],
  ['--vscode-panel-background', '#1f1f1f'],
];

test('a part\'s picture clears only that part, so another extension\'s parts are untouched', () => {
  const rules = seeThroughRules(THEME, new Set(['sidebar']), 'images');
  assert.match(rules, /\.monaco-workbench \.part\.sidebar \{--modern-ui-shell-background: transparent !important;[^}]*--vscode-sideBar-background: transparent !important;/);
  assert.match(rules, /^\.monaco-workbench,$/m);
  assert.match(rules, /^\.monaco-workbench \.part\.sidebar > \.content,$/m);
  assert.doesNotMatch(rules, /\.part\.editor|\.part\.panel|notification/);
  assert.match(rules, /filter: url\(#background-view-images-editor-key\)/);
});

test('a full-window picture rewrites the variables for the whole workbench', () => {
  const rules = seeThroughRules(THEME, new Set(['fullscreen', 'editor']), 'video');
  assert.match(rules, /^\.monaco-workbench \{--modern-ui-shell-background/m);
  assert.match(rules, /^\.monaco-workbench \.part,$/m);
  assert.match(rules, /\.monaco-workbench \.notification-toast \{ background-color: var\(--vscode-notifications-background\) !important; \}/);
  assert.match(rules, /\.part\.editor \.title \.tab\.active/);
  assert.match(rules, /filter: url\(#background-view-video-editor-key\)/);
});

test('nothing covered writes no rules', () => {
  assert.equal(seeThroughRules(THEME, new Set(), 'video'), '');
});
