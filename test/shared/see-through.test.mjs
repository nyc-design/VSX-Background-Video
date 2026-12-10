import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seeThroughDeclarations, seeThroughRules } from '../../shared/page/see-through.js';

test('see-through clears the shell, keeps overlays at 60% and leaves other colors alone', () => {
  const css = seeThroughDeclarations([
    ['--vscode-editor-background', '#1e1e1e'],
    ['--vscode-menu-background', '#252526'],
    ['--vscode-editor-foreground', '#d4d4d4'],
    ['--vscode-tab-activeBackground', '#000000'],
    ['--vscode-editorWidget-background', '#25252680'],
    ['--vscode-input-background', '#fff'],
    ['--vscode-list-hoverBackground', 'rgb(1, 2, 3)'],
    ['--vscode-editorHoverWidget-background', 'rgba(17, 17, 17, 0.94)'],
    ['--vscode-badge-background', 'hsl(10 20% 30%)'],
  ]);
  assert.match(css, /--vscode-editor-background: transparent !important;/);
  // Hex or rgba(), not color-mix(): webviews such as Mermaid's preview parse the computed rgba() color.
  assert.match(css, /--vscode-menu-background: #25252699 !important;/);
  assert.match(css, /--vscode-editorWidget-background: #2525264d !important;/);
  assert.match(css, /--vscode-input-background: #ffffff99 !important;/);
  assert.match(css, /--vscode-list-hoverBackground: rgba\(1, 2, 3, 0\.6\) !important;/);
  // VS Code's form for a theme color that isn't opaque, e.g. Lunar Dark's '#111111ef'.
  assert.match(css, /--vscode-editorHoverWidget-background: rgba\(17, 17, 17, 0\.564\) !important;/);
  assert.match(css, /--vscode-badge-background: color-mix\(in srgb, hsl\(10 20% 30%\) 60%, transparent\) !important;/);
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

test('tab strips keep the theme\'s strip color half clear, and the selected tab its part\'s color', () => {
  const theme = [['--vscode-editorGroupHeader-tabsBackground', '#004052'], ['--vscode-panel-background', '#002b36'], ['--vscode-sideBar-background', '#00212b'], ['--vscode-editor-background', '#002b36']];
  const rules = seeThroughRules(theme, new Set(['fullscreen']), 'images');
  // The editor writes these two with opaque colors, outside the --vscode-* variables.
  assert.match(rules, /^\.monaco-workbench \{ --modern-ui-connected-tab-strip-background: #00405299 !important; \}$/m);
  assert.match(rules, /^\.monaco-workbench \.part\.panel \{ --modern-ui-connected-tab-surface: #002b3699 !important; \}$/m);
  assert.match(rules, /^\.monaco-workbench \.part\.auxiliarybar \{ --modern-ui-connected-tab-surface: #00212b99 !important; \}$/m);
  // An editor without those variables keeps the clear strip and the light wash on the active tab.
  assert.match(rules, /\.part\.editor \.title \.tabs-and-actions-container \{ background-color: var\(--modern-ui-connected-tab-strip-background, transparent\) !important; \}/);
  assert.match(rules, /\.part\.editor \.title \.tab\.active \{ background-color: var\(--modern-ui-connected-tab-surface, var\(--vscode-tab-activeBackground\)\) !important; \}/);

  // A picture behind the panel alone leaves the other parts' strips as the theme has them.
  const panelOnly = seeThroughRules(theme, new Set(['panel']), 'images');
  assert.match(panelOnly, /^\.monaco-workbench \.part\.panel \{ --modern-ui-connected-tab-strip-background: #00405299 !important; \}$/m);
  assert.doesNotMatch(panelOnly, /\.part\.sidebar \{ --modern-ui-connected-tab-surface/);
  assert.doesNotMatch(panelOnly, /tabs-and-actions-container/);
});
