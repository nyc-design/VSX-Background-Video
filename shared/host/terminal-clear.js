// See-through needs the terminal to paint no background of its own. xterm's GPU renderer draws the
// theme's terminal background into a WebGL canvas, and Safari on macOS skips SVG filters on such a
// canvas, so a color key in the page can't clear it. Instead the color is made transparent at the
// source: terminal.background with alpha 00 for the current theme, e.g.
//   "workbench.colorCustomizations": { "[Lunar Dark]": { "terminal.background": "#00000000" } }
// The terminal sits on its part (panel, editor or side bar), which still paints its own color, so the
// terminal looks the same when nothing is behind it. A terminal.background the user set is kept.
const vscode = require('vscode');

// Transparent black on dark themes and transparent white on light ones, so xterm's minimum contrast
// ratio still measures text against a color like the theme's.
const CLEAR_COLORS = { dark: '#00000000', light: '#ffffff00' };
const isOurs = (color) => Object.values(CLEAR_COLORS).includes(color);

function clearColor() {
  const kind = vscode.window.activeColorTheme.kind;
  return kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight ? CLEAR_COLORS.light : CLEAR_COLORS.dark;
}

const userCustomizations = (workbench) => workbench.inspect('colorCustomizations')?.globalValue ?? {};

// Adds the transparent terminal.background for the current theme, if it isn't there yet.
async function keepTerminalClear() {
  const workbench = vscode.workspace.getConfiguration('workbench');
  const theme = workbench.get('colorTheme');
  if (!theme) return;
  const customizations = userCustomizations(workbench);
  const scope = `[${theme}]`;
  const current = customizations[scope]?.['terminal.background'];
  const wanted = clearColor();
  if (current === wanted || (current !== undefined && !isOurs(current))) return;
  await workbench.update('colorCustomizations', { ...customizations, [scope]: { ...customizations[scope], 'terminal.background': wanted } }, vscode.ConfigurationTarget.Global);
}

// Keeps the terminal clear now, after every theme change and after every change to the colors, while
// wanted() is true (the extension hasn't been removed from the editor). Both extensions share the one
// color, so when Remove from Editor in one of them takes it away, the other one adds it back. Returns a disposable.
function watchTerminalClear(reportErrors, wanted) {
  const keep = () => (wanted() ? reportErrors(keepTerminalClear) : undefined);
  keep();
  const watchers = [
    vscode.window.onDidChangeActiveColorTheme(keep),
    vscode.workspace.onDidChangeConfiguration((event) => { if (event.affectsConfiguration('workbench.colorCustomizations')) keep(); }),
  ];
  return { dispose: () => watchers.forEach((watcher) => watcher.dispose()) };
}

// Removes every transparent terminal.background this added, for Remove from Editor.
async function releaseTerminalClear() {
  const workbench = vscode.workspace.getConfiguration('workbench');
  const customizations = userCustomizations(workbench);
  let changed = false;
  const released = Object.fromEntries(Object.entries(customizations).flatMap(([scope, colors]) => {
    if (!scope.startsWith('[') || !isOurs(colors?.['terminal.background'])) return [[scope, colors]];
    changed = true;
    const { 'terminal.background': removed, ...rest } = colors;
    return Object.keys(rest).length ? [[scope, rest]] : [];
  }));
  if (changed) await workbench.update('colorCustomizations', Object.keys(released).length ? released : undefined, vscode.ConfigurationTarget.Global);
}

module.exports = { keepTerminalClear, watchTerminalClear, releaseTerminalClear };
