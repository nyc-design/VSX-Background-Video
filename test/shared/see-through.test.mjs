import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seeThroughDeclarations, uncoveredPartRules } from '../../shared/page/see-through.js';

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
