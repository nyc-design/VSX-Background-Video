// The Library view: a native tree of WebDAV sources. Listing runs in the extension
// host, so it needs no CORS. Clicking a video plays it in the browser; clicking an image
// adds it to a background image area, and the extension host downloads it.
const vscode = require('vscode');
const { createClient } = require('webdav');

const VIDEO_FILE = /\.(mkv|mp4|m4v|mov|webm)$/i;
// What src/images.js accepts; it checks the downloaded bytes too.
const IMAGE_FILE = /\.(png|jpe?g|gif|webp|avif|bmp)$/i;
const settings = () => vscode.workspace.getConfiguration('backgroundVideo');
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
// password are asked for separately, so they go to secret storage rather than settings.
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
    if (!source.username) return null;
    return { username: source.username, password: (await this.context.secrets.get(secretKey(source))) ?? '' };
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
    if (IMAGE_FILE.test(node.entry.basename)) {
      item.iconPath = new vscode.ThemeIcon('file-media');
      item.description = node.entry.size ? `${(node.entry.size / 1e6).toFixed(1)} MB` : undefined;
      item.command = { command: 'backgroundVideo.addImage', title: 'Add as Background Image', arguments: [url] };
      item.contextValue = 'image';
    } else {
      item.iconPath = new vscode.ThemeIcon('device-camera-video');
      item.description = node.entry.size ? `${(node.entry.size / 1e9).toFixed(1)} GB` : undefined;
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
        .filter((entry) => entry.type === 'directory' || VIDEO_FILE.test(entry.basename) || IMAGE_FILE.test(entry.basename))
        .sort((left, right) => (left.type === right.type ? left.basename.localeCompare(right.basename, undefined, { numeric: true }) : left.type === 'directory' ? -1 : 1));
      if (!visible.length) return [{ kind: 'message', label: 'No folders, videos or images here' }];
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
    // The new password is tried from memory and stored only once the source is kept, so a
    // wrong password the user backs out of doesn't replace the working one already saved.
    const credentials = source.username ? { username: source.username, password } : null;
    try {
      await (await this.client(source, credentials ?? {})).getDirectoryContents('/');
    } catch (error) {
      const choice = await vscode.window.showWarningMessage(`Couldn't list ${source.url}: ${error.message}`, 'Add Anyway');
      if (choice !== 'Add Anyway') return;
    }
    // Settings go first: VS Code refuses the write while settings.json has a syntax error,
    // and then the saved password must stay the one the saved source uses.
    const replaced = this.sources().filter((existing) => existing.url === source.url);
    await settings().update('webdavSources', [...this.sources().filter((existing) => existing.url !== source.url), source], vscode.ConfigurationTarget.Global);
    if (password) await this.context.secrets.store(secretKey(source), password);
    else await this.context.secrets.delete(secretKey(source));
    for (const old of replaced) {
      if (secretKey(old) !== secretKey(source)) await this.context.secrets.delete(secretKey(old));
    }
    this.refresh();
  }

  async removeSource(node) {
    const source = node?.source;
    if (!source) return;
    // Settings go first, as in addSource: if VS Code refuses the write, the source and its password both stay.
    await settings().update('webdavSources', this.sources().filter((existing) => existing.url !== source.url), vscode.ConfigurationTarget.Global);
    await this.context.secrets.delete(secretKey(source));
    this.refresh();
  }
}

module.exports = { Library, sourceFor, sourceUrlProblem };
