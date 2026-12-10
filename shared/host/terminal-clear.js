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

// Keeps the terminal clear while wanted() is true: the extension hasn't been removed from the editor
// and its See-through UI is on. update() applies a change of wanted(): it adds the color, or takes it
// away when wanted() turned from true to false in this window (See-through turned off, or Remove from Editor).
// Both extensions share the one color, so each also adds it back after every theme change and every
// change to the colors while it wants it; that is how one keeps it when the other lets go.
// The theme picker shows a theme before it saves workbench.colorTheme, so the theme event comes while
// the setting still names the old theme. The setting's own change is what names the new one.
// Nothing is taken away at start: the other extension may want the color, and every window that opened
// would take it from under that extension's terminals.
// Returns { update, dispose }.
function watchTerminalClear(reportErrors, wanted) {
  let last = false;
  const update = () => reportErrors(async () => {
    const now = Boolean(wanted());
    if (now) await keepTerminalClear();
    else if (last) await releaseTerminalClear();
    last = now;
  });
  const keep = () => (wanted() ? reportErrors(keepTerminalClear) : undefined);
  update();
  const watchers = [
    vscode.window.onDidChangeActiveColorTheme(keep),
    vscode.workspace.onDidChangeConfiguration((event) => { if (event.affectsConfiguration('workbench.colorCustomizations') || event.affectsConfiguration('workbench.colorTheme')) keep(); }),
  ];
  return { update, dispose: () => watchers.forEach((watcher) => watcher.dispose()) };
}

// Removes every transparent terminal.background this added.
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
