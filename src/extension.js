const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');

const BLOCK_START = '<!-- background-video-start -->';
const BLOCK_END = '<!-- background-video-end -->';
const BLOCK_PATTERN = /<!-- background-video-start -->[\s\S]*?<!-- background-video-end -->\n?/g;

// The editor serves files under its app root to the page, so the player and its
// state file live next to workbench.html. The page's CSP allows same-origin scripts.
const workbenchDir = () => path.join(vscode.env.appRoot, 'out', 'vs', 'code', 'browser', 'workbench');
const playerDir = () => path.join(workbenchDir(), 'background-video');

function writeAtomically(file, content) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, content);
  fs.renameSync(temporary, file);
}

// Copies the player into the app root and adds its <script> tag to workbench.html.
// Returns true when workbench.html changed, which takes a window reload to apply.
function installPlayer(context) {
  const version = context.extension.packageJSON.version;
  const target = playerDir();
  const versionFile = path.join(target, '.version');
  if (!fs.existsSync(versionFile) || fs.readFileSync(versionFile, 'utf8') !== version) {
    for (const name of fs.existsSync(target) ? fs.readdirSync(target) : []) {
      if (name.endsWith('.js')) fs.rmSync(path.join(target, name));
    }
    fs.cpSync(path.join(context.extensionPath, 'dist', 'player'), target, { recursive: true });
    fs.writeFileSync(versionFile, version);
  }

  const htmlFile = path.join(workbenchDir(), 'workbench.html');
  const original = fs.readFileSync(htmlFile, 'utf8');
  const scriptUrl = `{{WORKBENCH_WEB_BASE_URL}}/out/vs/code/browser/workbench/background-video/player.js?v=${version}`;
  const patched = original
    .replace(BLOCK_PATTERN, '')
    .replace('</html>', `${BLOCK_START}\n<script type="module" src="${scriptUrl}"></script>\n${BLOCK_END}\n</html>`);
  if (patched === original) return false;
  writeAtomically(htmlFile, patched);
  return true;
}

function uninstallPlayer() {
  const htmlFile = path.join(workbenchDir(), 'workbench.html');
  const original = fs.readFileSync(htmlFile, 'utf8');
  const cleaned = original.replace(BLOCK_PATTERN, '');
  if (cleaned !== original) writeAtomically(htmlFile, cleaned);
  fs.rmSync(playerDir(), { recursive: true, force: true });
}

// "1:02:03", "2:03" or "123" to seconds.
function parseTime(text) {
  const parts = text.trim().split(':').map(Number);
  if (!parts.length || parts.some((part) => !Number.isFinite(part) || part < 0)) return undefined;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

const PERSISTED_KEYS = ['opacity', 'volume', 'fit', 'area', 'seeThrough'];

// The pane's controls talk to the player in the page directly (see media/pane.js).
// This provider only loads the pane and saves what it changes into the settings.
function createPaneProvider(context, settings, setPaused) {
  let view = null;
  const postSettings = () => {
    if (!view) return;
    const config = settings();
    view.webview.postMessage({ type: 'settings', settings: Object.fromEntries(['url', ...PERSISTED_KEYS].map((key) => [key, config.get(key)])) });
  };
  const provider = {
    resolveWebviewView(webviewView) {
      view = webviewView;
      const { webview } = webviewView;
      const media = vscode.Uri.joinPath(context.extensionUri, 'media');
      webview.options = { enableScripts: true, localResourceRoots: [media] };
      const script = webview.asWebviewUri(vscode.Uri.joinPath(media, 'pane.js'));
      const style = webview.asWebviewUri(vscode.Uri.joinPath(media, 'pane.css'));
      webview.html = fs.readFileSync(path.join(context.extensionPath, 'media', 'pane.html'), 'utf8')
        .replaceAll('{{cspSource}}', webview.cspSource)
        .replace('{{script}}', script.toString())
        .replace('{{style}}', style.toString());
      webview.onDidReceiveMessage(async (message) => {
        if (message.type === 'ready') postSettings();
        if (message.type === 'open') {
          await context.globalState.update('paused', false);
          await settings().update('url', String(message.url).trim(), vscode.ConfigurationTarget.Global);
        }
        if (message.type === 'close') await settings().update('url', '', vscode.ConfigurationTarget.Global);
        if (message.type === 'paused') await setPaused(Boolean(message.value));
        if (message.type === 'setting' && PERSISTED_KEYS.includes(message.key)) {
          await settings().update(message.key, message.value, vscode.ConfigurationTarget.Global);
        }
      });
      webviewView.onDidDispose(() => { view = null; });
    },
    postSettings,
  };
  return provider;
}

function activate(context) {
  const settings = () => vscode.workspace.getConfiguration('backgroundVideo');
  let pendingCommand = null;

  // The page polls state.json, so playback state and one-shot commands (seek, skip)
  // reach it without a reload. Each command has a new id so the page runs it once.
  const writeState = () => {
    const config = settings();
    const url = config.get('url', '');
    const seeThrough = Boolean(url) && config.get('seeThrough', true);
    const state = {
      url,
      area: config.get('area', 'fullscreen'),
      layer: seeThrough ? 'behind' : 'over',
      opacity: config.get('opacity', 0.4),
      fit: config.get('fit', 'cover'),
      volume: config.get('volume', 1),
      paused: context.globalState.get('paused', false),
      command: pendingCommand,
    };
    try {
      writeAtomically(path.join(playerDir(), 'state.json'), JSON.stringify(state));
    } catch (error) {
      console.error('background-video: could not write state.json', error);
    }
    updateStatusBar(state);
  };

  const sendCommand = (type, value) => {
    pendingCommand = { id: Date.now(), type, value };
    writeState();
  };

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.command = 'backgroundVideo.togglePlay';
  context.subscriptions.push(statusBar);
  const updateStatusBar = (state) => {
    if (!state.url) return statusBar.hide();
    statusBar.text = state.paused ? '$(device-camera-video) $(play)' : '$(device-camera-video) $(debug-pause)';
    statusBar.tooltip = `${state.paused ? 'Play' : 'Pause'} background video\n${state.url.replace(/\/\/[^@/]*@/, '//')}`;
    statusBar.show();
  };

  const setPaused = async (paused) => {
    await context.globalState.update('paused', paused);
    writeState();
  };

  const pane = createPaneProvider(context, settings, setPaused);
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('backgroundVideo.pane', pane, {
    webviewOptions: { retainContextWhenHidden: true },
  }));

  const register = (id, handler) => context.subscriptions.push(vscode.commands.registerCommand(id, handler));
  register('backgroundVideo.open', async () => {
    const url = await vscode.window.showInputBox({
      prompt: 'Video URL (MKV or MP4). Use https://user:password@host/path for Basic auth.',
      value: settings().get('url', ''),
      ignoreFocusOut: true,
    });
    if (url === undefined) return;
    await context.globalState.update('paused', false);
    await settings().update('url', url.trim(), vscode.ConfigurationTarget.Global);
  });
  register('backgroundVideo.togglePlay', () => setPaused(!context.globalState.get('paused', false)));
  register('backgroundVideo.skipForward', () => sendCommand('skip', 30));
  register('backgroundVideo.skipBack', () => sendCommand('skip', -10));
  register('backgroundVideo.nextAudioTrack', () => sendCommand('nextAudioTrack'));
  register('backgroundVideo.seek', async () => {
    const text = await vscode.window.showInputBox({ prompt: 'Go to time (h:mm:ss, m:ss or seconds)' });
    const seconds = text === undefined ? undefined : parseTime(text);
    if (seconds !== undefined) sendCommand('seek', seconds);
  });
  register('backgroundVideo.close', () => settings().update('url', '', vscode.ConfigurationTarget.Global));
  register('backgroundVideo.uninstall', async () => {
    uninstallPlayer();
    const choice = await vscode.window.showInformationMessage('Background Video was removed from the editor. Reload to finish.', 'Reload');
    if (choice) vscode.commands.executeCommand('workbench.action.reloadWindow');
  });

  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
    if (!event.affectsConfiguration('backgroundVideo')) return;
    writeState();
    pane.postSettings();
  }));

  let changed = false;
  try {
    changed = installPlayer(context);
  } catch (error) {
    vscode.window.showErrorMessage(`Background Video could not install its player into ${workbenchDir()}: ${error.message}`);
    return;
  }
  writeState();
  if (changed) {
    vscode.window.showInformationMessage('Background Video was added to the editor. Reload to start it.', 'Reload').then((choice) => {
      if (choice) vscode.commands.executeCommand('workbench.action.reloadWindow');
    });
  }
}

module.exports = { activate, deactivate() {} };
