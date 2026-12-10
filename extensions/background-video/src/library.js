// The Library view: a native tree of WebDAV sources. Listing runs in the extension
// host, so it needs no CORS. Clicking a video plays it in the browser.
// The sources and their passwords are kept in library.json in the extension's global storage, which a
// Coder workspace shares with every other workspace. Neither settings.json nor the editor's secret
// storage is shared: code-server keeps secrets in the browser, sealed with a key of the workspace's own.
const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const { createClient } = require('webdav');
const { writeAtomically } = require('../../../shared/host/files.js');

const VIDEO_FILE = /\.(mkv|mp4|m4v|mov|webm)$/i;
const LIBRARY_FILE = 'library.json';
const settings = () => vscode.workspace.getConfiguration('backgroundVideo');
// Where versions up to 0.10 kept a source's password, next to backgroundVideo.webdavSources in settings.
const secretKey = (source) => `webdav:${source.username ?? ''}@${source.url}`;

// The source whose folder holds url: same scheme, host and port, and a path under the
// source's path at a segment boundary. A plain prefix test would also match
// https://dav.example.com.evil.net/ for the source https://dav.example.com and send it the password.
function sourceFor(sources, url) {
  let target;
  try {
    target = new URL(url);
  } catch {
    return undefined;
  }
  let best;
  for (const source of sources) {
    let base;
    try {
      base = new URL(source.url);
    } catch {
      continue;
    }
    const folder = base.pathname.endsWith('/') ? base.pathname : `${base.pathname}/`;
    const inside = target.pathname === base.pathname || target.pathname.startsWith(folder);
    if (target.origin === base.origin && inside && (!best || folder.length > best.folder.length)) best = { source, folder };
  }
  return best?.source;
}

// undefined when url can be a WebDAV source, otherwise why not. The user name and
// password are asked for separately, so they never show in the URL.
function sourceUrlProblem(url) {
  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch {
    return 'Enter an http(s) URL';
  }
  if (!/^https?:$/.test(parsed.protocol)) return 'Enter an http(s) URL';
  if (parsed.username || parsed.password) return 'Leave the user name and password out of the URL; the next steps ask for them';
  return undefined;
}

// Joins a source URL and a WebDAV path, encoding each path segment.
function fileUrl(source, filename) {
  const base = source.url.endsWith('/') ? source.url : `${source.url}/`;
  const relative = filename.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
  return new URL(relative, base).href;
}

class Library {
  constructor(context) {
    this.context = context;
    this.directory = context.globalStorageUri.fsPath;
    this.file = path.join(this.directory, LIBRARY_FILE);
    this.changed = new vscode.EventEmitter();
    this.onDidChangeTreeData = this.changed.event;
  }

  // The saved sources with their passwords, e.g. [{ name, url, username, password }].
  saved() {
    try {
      const { sources } = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Array.isArray(sources) ? sources : [];
    } catch {
      return [];
    }
  }

  // Only the owner can read the file, because it holds the passwords.
  save(sources) {
    fs.mkdirSync(this.directory, { recursive: true });
    writeAtomically(this.file, `${JSON.stringify({ sources }, null, 2)}\n`, 0o600);
    this.refresh();
  }

  // The sources without their passwords, for the tree and for matching URLs.
  sources() {
    return this.saved().map(({ password, ...source }) => source);
  }

  // Moves sources from backgroundVideo.webdavSources and their passwords from secret storage into
  // library.json, where every workspace sees them. A source already in library.json is kept as it is.
  async importSettings() {
    const old = settings().get('webdavSources', []);
    if (!old.length) return;
    const saved = this.saved();
    const known = new Set(saved.map((source) => source.url));
    const added = [];
    for (const source of old) {
      if (known.has(source.url)) continue;
      const password = source.username ? await this.context.secrets.get(secretKey(source)) : undefined;
      added.push({ ...source, password: password || undefined });
    }
    if (added.length) this.save([...saved, ...added]);
    await settings().update('webdavSources', undefined, vscode.ConfigurationTarget.Global);
    for (const source of old) await this.context.secrets.delete(secretKey(source));
  }

  // Refreshes the tree when another window or workspace changes library.json. Returns a disposable.
  watch() {
    fs.mkdirSync(this.directory, { recursive: true });
    let timer = null;
    const watcher = fs.watch(this.directory, (event, name) => {
      if (name !== LIBRARY_FILE) return;
      clearTimeout(timer);
      timer = setTimeout(() => this.refresh(), 100);
    });
    // The extension's subscriptions close the watcher; on its own it doesn't keep a process (a test run) alive.
    watcher.unref();
    return { dispose: () => { clearTimeout(timer); watcher.close(); } };
  }

  refresh() {
    this.changed.fire(undefined);
  }

  async credentials(source) {
    if (!source.username) return null;
    return { username: source.username, password: this.saved().find((saved) => saved.url === source.url)?.password ?? '' };
  }

  // The Basic auth header the player needs for a URL under one of the sources, or ''.
  async authorizationFor(url) {
    const source = sourceFor(this.sources(), url);
    const credentials = source && (await this.credentials(source));
    return credentials ? `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64')}` : '';
  }

  async client(source, credentials) {
    return createClient(source.url, (credentials ?? (await this.credentials(source))) ?? {});
  }

  getTreeItem(node) {
    if (node.kind === 'source') {
      const item = new vscode.TreeItem(node.source.name, vscode.TreeItemCollapsibleState.Collapsed);
      item.iconPath = new vscode.ThemeIcon('server');
      item.description = new URL(node.source.url).host;
      item.tooltip = node.source.url;
      item.contextValue = 'source';
      return item;
    }
    if (node.kind === 'message') {
      const item = new vscode.TreeItem(node.label);
      item.iconPath = new vscode.ThemeIcon(node.icon ?? 'info');
      return item;
    }
    const isFolder = node.entry.type === 'directory';
    const item = new vscode.TreeItem(node.entry.basename, isFolder ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    if (isFolder) {
      item.iconPath = new vscode.ThemeIcon('folder');
      return item;
    }
    const url = fileUrl(node.source, node.entry.filename);
    item.tooltip = url;
    item.iconPath = new vscode.ThemeIcon('device-camera-video');
    item.description = node.entry.size ? `${(node.entry.size / 1e9).toFixed(1)} GB` : undefined;
    item.command = { command: 'backgroundVideo.playUrl', title: 'Play', arguments: [url] };
    item.contextValue = 'video';
    return item;
  }

  async getChildren(node) {
    if (!node) {
      const sources = this.sources();
      return sources.map((source) => ({ kind: 'source', source, path: '/' }));
    }
    if (node.kind === 'message') return [];
    const source = node.source;
    const path = node.kind === 'source' ? '/' : node.entry.filename;
    try {
      const entries = await (await this.client(source)).getDirectoryContents(path);
      const visible = entries
        .filter((entry) => entry.type === 'directory' || VIDEO_FILE.test(entry.basename))
        .sort((left, right) => (left.type === right.type ? left.basename.localeCompare(right.basename, undefined, { numeric: true }) : left.type === 'directory' ? -1 : 1));
      if (!visible.length) return [{ kind: 'message', label: 'No folders or videos here' }];
      return visible.map((entry) => ({ kind: 'entry', source, entry }));
    } catch (error) {
      return [{ kind: 'message', label: `Couldn't list ${path}: ${error.message}`, icon: 'error' }];
    }
  }

  async addSource() {
    const url = await vscode.window.showInputBox({
      title: 'Add WebDAV Source (1/3)',
      prompt: 'WebDAV URL, for example https://dav.example.com/media/',
      ignoreFocusOut: true,
      validateInput: sourceUrlProblem,
    });
    if (!url) return;
    const username = await vscode.window.showInputBox({ title: 'Add WebDAV Source (2/3)', prompt: 'Username (leave empty if none)', ignoreFocusOut: true });
    if (username === undefined) return;
    let password = '';
    if (username) {
      password = await vscode.window.showInputBox({ title: 'Add WebDAV Source (3/3)', prompt: 'Password', password: true, ignoreFocusOut: true });
      if (password === undefined) return;
    }
    const source = { name: new URL(url.trim()).host, url: url.trim(), username: username || undefined };
    // The new password is tried first and saved only once the source is kept, so a
    // wrong password the user backs out of doesn't replace the working one already saved.
    const credentials = source.username ? { username: source.username, password } : null;
    try {
      await (await this.client(source, credentials ?? {})).getDirectoryContents('/');
    } catch (error) {
      const choice = await vscode.window.showWarningMessage(`Couldn't list ${source.url}: ${error.message}`, 'Add Anyway');
      if (choice !== 'Add Anyway') return;
    }
    this.save([...this.saved().filter((existing) => existing.url !== source.url), { ...source, password: password || undefined }]);
  }

  async removeSource(node) {
    const source = node?.source;
    if (!source) return;
    this.save(this.saved().filter((existing) => existing.url !== source.url));
  }
}

module.exports = { Library, sourceFor, sourceUrlProblem };
