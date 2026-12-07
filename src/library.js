// The Library view: a native tree of WebDAV sources. Listing runs in the extension
// host, so it needs no CORS; only playback runs in the browser.
const vscode = require('vscode');
const { createClient } = require('webdav');

const VIDEO_FILE = /\.(mkv|mp4|m4v|mov|webm)$/i;
const settings = () => vscode.workspace.getConfiguration('backgroundVideo');
const secretKey = (source) => `webdav:${source.username ?? ''}@${source.url}`;

// Joins a source URL and a WebDAV path, encoding each path segment.
function fileUrl(source, filename) {
  const base = source.url.endsWith('/') ? source.url : `${source.url}/`;
  const relative = filename.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
  return new URL(relative, base).href;
}

class Library {
  constructor(context) {
    this.context = context;
    this.changed = new vscode.EventEmitter();
    this.onDidChangeTreeData = this.changed.event;
  }

  sources() {
    return settings().get('webdavSources', []);
  }

  refresh() {
    this.changed.fire();
  }

  async credentials(source) {
    const password = (await this.context.secrets.get(secretKey(source))) ?? '';
    return source.username ? { username: source.username, password } : null;
  }

  // The Basic auth header the player needs for a URL under one of the sources, or ''.
  async authorizationFor(url) {
    const source = this.sources().find((candidate) => url.startsWith(candidate.url));
    const credentials = source && (await this.credentials(source));
    return credentials ? `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64')}` : '';
  }

  async client(source) {
    return createClient(source.url, (await this.credentials(source)) ?? {});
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
    item.iconPath = new vscode.ThemeIcon(isFolder ? 'folder' : 'file-media');
    if (!isFolder) {
      const url = fileUrl(node.source, node.entry.filename);
      item.description = node.entry.size ? `${(node.entry.size / 1e9).toFixed(1)} GB` : undefined;
      item.tooltip = url;
      item.command = { command: 'backgroundVideo.playUrl', title: 'Play', arguments: [url] };
      item.contextValue = 'video';
    }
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
      validateInput: (value) => (/^https?:\/\/[^/]+/.test(value.trim()) ? undefined : 'Enter an http(s) URL'),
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
    if (password) await this.context.secrets.store(secretKey(source), password);
    try {
      await (await this.client(source)).getDirectoryContents('/');
    } catch (error) {
      const choice = await vscode.window.showWarningMessage(`Couldn't list ${source.url}: ${error.message}`, 'Add Anyway');
      if (choice !== 'Add Anyway') return;
    }
    await settings().update('webdavSources', [...this.sources().filter((existing) => existing.url !== source.url), source], vscode.ConfigurationTarget.Global);
    this.refresh();
  }

  async removeSource(node) {
    const source = node?.source;
    if (!source) return;
    await this.context.secrets.delete(secretKey(source));
    await settings().update('webdavSources', this.sources().filter((existing) => existing.url !== source.url), vscode.ConfigurationTarget.Global);
    this.refresh();
  }
}

module.exports = { Library };
