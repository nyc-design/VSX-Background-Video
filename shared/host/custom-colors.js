// Tells the page which theme colors the user's settings set for this window, so See-through UI leaves
// them alone. Extensions such as Themetree and Peacock color the title bar, status bar and activity bar
// per window through workbench.colorCustomizations, and the page can't tell those colors from the theme's.
// Each window writes its color keys to <folder>/<window key>.json next to workbench.html, e.g.
// ["statusBar.background", "titleBar.activeBackground"], which the page reads (shared/page/see-through.js).
const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const { writeAtomically } = require('./files.js');

// The window's folder or .code-workspace path, which the page also finds in its URL (?folder= or
// ?workspace=), as a file name: base64url of the path, e.g. '/workspaces/app' → 'L3dvcmtzcGFjZXMvYXBw'.
function windowKey() {
  const workspaceFile = vscode.workspace.workspaceFile;
  const uri = workspaceFile && workspaceFile.scheme !== 'untitled' ? workspaceFile : vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!uri) return null;
  const windowPath = uri.path.length > 1 ? uri.path.replace(/\/+$/, '') : uri.path;
  return Buffer.from(windowPath).toString('base64url');
}

// Whether a theme-scoped key such as '[Lunar Dark]', '[*Dark*]' or '[Light+][Quiet Light]' names theme.
function scopeMatches(scope, theme) {
  return [...scope.matchAll(/\[([^\]]+)\]/g)].some(([, pattern]) => {
    const glob = pattern.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    return new RegExp(`^${glob}$`).test(theme);
  });
}

// The color keys workbench.colorCustomizations sets for the current theme, from every settings scope.
function customColorKeys() {
  const workbench = vscode.workspace.getConfiguration('workbench');
  const theme = workbench.get('colorTheme') ?? '';
  const keys = new Set();
  for (const [key, value] of Object.entries(workbench.get('colorCustomizations') ?? {})) {
    if (!key.startsWith('[')) keys.add(key);
    else if (value && typeof value === 'object' && scopeMatches(key, theme)) for (const scoped of Object.keys(value)) keys.add(scoped);
  }
  return [...keys].sort();
}

// Writes this window's keys into directory now and after every change to the colors or the theme, while
// wanted() is true. Returns a disposable.
function watchCustomColors(directory, wanted, reportErrors) {
  const write = () => reportErrors(async () => {
    const key = windowKey();
    if (!key || !wanted()) return;
    const file = path.join(directory, `${key}.json`);
    const content = JSON.stringify(customColorKeys());
    let current = null;
    try {
      current = fs.readFileSync(file, 'utf8');
    } catch {
      // Not written yet.
    }
    if (current === content) return;
    fs.mkdirSync(directory, { recursive: true });
    writeAtomically(file, content);
  });
  write();
  const watchers = [
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('workbench.colorCustomizations') || event.affectsConfiguration('workbench.colorTheme')) write();
    }),
    vscode.window.onDidChangeActiveColorTheme(write),
  ];
  return { write, dispose: () => watchers.forEach((watcher) => watcher.dispose()) };
}

module.exports = { windowKey, scopeMatches, customColorKeys, watchCustomColors };
