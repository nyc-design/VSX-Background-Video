const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const { Library } = require('./library');
const workbench = require('../../../shared/host/workbench.js');
const { loadPane } = require('../../../shared/host/pane.js');
const terminalClear = require('../../../shared/host/terminal-clear.js');
const { DISPLAY_KEYS, PLAYER_NOT_RUNNING, SKIP_BACK_SECONDS, SKIP_FORWARD_SECONDS, withoutCredentials } = require('./common.js');

const NAME = 'Background Video';
// The player lives in this folder next to workbench.html (see shared/host/workbench.js).
const PLAYER_FOLDER = 'background-video';
const installOptions = (context) => ({ source: path.join(context.extensionPath, 'dist', 'player'), folder: PLAYER_FOLDER, entry: 'player.js' });
// Set by Remove Player from Editor, so activation doesn't put the player back on the next start.
const REMOVED_KEY = 'playerRemoved';
const installPlayer = (context) => workbench.installPageScript(installOptions(context));
// 0.7.0 previews kept background images in background-video-images; Background Images owns them now,
// so activation removes that folder and Remove Player from Editor removes it too.
const OLD_IMAGES_FOLDER = 'background-video-images';
const uninstallPlayer = () => workbench.uninstallPageScript(PLAYER_FOLDER, [PLAYER_FOLDER, OLD_IMAGES_FOLDER]);
const reportErrors = (action) => workbench.reportErrors(NAME, action);

// "1:02:03", "2:03" or "123" to seconds; anything else, including "", to undefined.
function parseTime(text) {
  const parts = text.trim().split(':');
  if (parts.some((part) => !/^\d+(\.\d+)?$/.test(part))) return undefined;
  return parts.reduce((total, part) => total * 60 + Number(part), 0);
}

// What the player is asked to open. https://user:password@host/path becomes a Basic header here,
// so the password never travels in the URL to the page, its status, the pane or the status bar.
// Other URLs get their Library source's credentials, if any.
async function playRequest(url, library) {
  if (!url) return { url: '', authorization: '' };
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    parsed = null;
  }
  // The message leaves the URL out, because it may hold a password.
  if (!parsed || !/^https?:$/.test(parsed.protocol)) throw new Error('that isn\'t an http(s) URL. Enter the full address of a video, starting with https://.');
  if (!parsed.username && !parsed.password) return { url: parsed.href, authorization: await library.authorizationFor(parsed.href) };
  const authorization = `Basic ${Buffer.from(`${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`).toString('base64')}`;
  return { url: withoutCredentials(parsed.href), authorization };
}

const PANE_WAIT_MS = 5000;
// The pane holds a command for up to PAGE_WAIT_MS (6 s, in src/pane.js) until the page answers it,
// then says whether it went through; this waits a little longer for that answer.
const RELAY_ANSWER_MS = 8000;

// Waits for start(resolve) to call resolve, or gives fallback after milliseconds.
async function settleWithin(milliseconds, fallback, start) {
  let timer;
  try {
    return await new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallback), milliseconds);
      start(resolve);
    });
  } finally {
    clearTimeout(timer);
  }
}

// The Player view. Its controls talk to the player in the page directly with
// postMessage (see src/pane.js). The extension saves what should persist, and sends
// this window's commands (Library clicks, palette commands) through the pane, the
// only path that reaches this window's page and no other.
function createPaneProvider(context, settings, handlers) {
  let view = null;
  // True once the pane's script listens for messages; VS Code drops messages posted before that.
  let ready = false;
  let nextRelayId = 1;
  const waitingForReady = [];
  const relayAnswers = new Map();
  const post = (message) => view?.webview.postMessage(message);
  const answerAllRelays = (answer) => {
    for (const resolve of relayAnswers.values()) resolve(answer);
    relayAnswers.clear();
  };
  const postSettings = () => {
    const config = settings();
    post({ type: 'settings', settings: Object.fromEntries(['url', 'shortcuts', ...DISPLAY_KEYS].map((key) => [key, config.get(key)])) });
  };
  return {
    resolveWebviewView(webviewView) {
      view = webviewView;
      ready = false;
      const { webview } = webviewView;
      loadPane(context, webview);
      webview.onDidReceiveMessage((message) => reportErrors(async () => {
        if (message.type === 'ready') {
          ready = true;
          for (const resolve of waitingForReady.splice(0)) resolve();
          postSettings();
        }
        if (message.type === 'relayed') {
          relayAnswers.get(message.id)?.(message);
          relayAnswers.delete(message.id);
        }
        if (message.type === 'open') await handlers.open(String(message.url));
        if (message.type === 'status') handlers.showStatus(message);
        if (message.type === 'setting' && DISPLAY_KEYS.includes(message.key)) {
          await settings().update(message.key, message.value, vscode.ConfigurationTarget.Global);
        }
      }));
      webviewView.onDidDispose(() => {
        view = null;
        ready = false;
        answerAllRelays({ ok: false, error: 'the Player pane closed before passing the command on.' });
        handlers.showStatus({});
      });
    },
    postSettings,
    isReady: () => ready,
    // A collapsed pane isn't loaded, so it is opened first and the command waits for its script.
    // The pane answers each command once the page has it, so a lost one shows an error.
    async relay(action, value) {
      if (!ready) {
        if (!view) await vscode.commands.executeCommand('backgroundVideo.pane.focus');
        await settleWithin(PANE_WAIT_MS, undefined, (resolve) => waitingForReady.push(resolve));
      }
      if (!ready) throw new Error('the Player pane didn\'t open, so this window\'s player can\'t be reached. Open the Background Video side bar and try again.');
      const id = nextRelayId++;
      const answer = await settleWithin(RELAY_ANSWER_MS, { ok: false }, (resolve) => {
        relayAnswers.set(id, resolve);
        Promise.resolve(post({ type: 'relay', id, action, value })).then((delivered) => {
          if (!delivered) resolve({ ok: false, error: 'the Player pane didn\'t take the command. Open the Background Video side bar and try again.' });
        }, () => resolve({ ok: false }));
      });
      relayAnswers.delete(id);
      if (!answer.ok) throw new Error(answer.error || PLAYER_NOT_RUNNING);
    },
  };
}

function activate(context) {
  const settings = () => vscode.workspace.getConfiguration('backgroundVideo');
  const library = new Library(context);

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.command = 'backgroundVideo.togglePlay';
  context.subscriptions.push(statusBar);
  // Whether this window's page has a video open, from the status the pane passes on.
  let videoOpen = false;

  // Opening a video after Remove Player from Editor puts the player back.
  async function restorePlayer() {
    if (!context.globalState.get(REMOVED_KEY)) return;
    await context.globalState.update(REMOVED_KEY, false);
    workbench.installAndOfferReload(NAME, installOptions(context));
    await terminalClear.keepTerminalClear();
  }

  const handlers = {
    async open(url) {
      const request = await playRequest(String(url ?? '').trim(), library);
      if (request.url) await restorePlayer();
      await pane.relay('open', request);
    },
    // The pane passes on this window's player status, e.g. { url, paused }.
    showStatus(status) {
      videoOpen = Boolean(status.url);
      if (!status.url) return statusBar.hide();
      statusBar.text = status.paused ? '$(device-camera-video) $(play)' : '$(device-camera-video) $(debug-pause)';
      statusBar.tooltip = `${status.paused ? 'Play' : 'Pause'} background video\n${withoutCredentials(status.url)}`;
      statusBar.show();
    },
  };
  const pane = createPaneProvider(context, settings, handlers);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('backgroundVideo.pane', pane, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.createTreeView('backgroundVideo.library', { treeDataProvider: library, showCollapseAll: true }),
  );

  const register = (id, handler) => context.subscriptions.push(vscode.commands.registerCommand(id, (...args) => reportErrors(() => handler(...args))));
  register('backgroundVideo.open', async () => {
    const url = await vscode.window.showInputBox({
      prompt: 'Video URL (MKV or MP4). Use https://user:password@host/path for Basic auth.',
      value: settings().get('url', ''),
      ignoreFocusOut: true,
    });
    if (url !== undefined) await handlers.open(url);
  });
  register('backgroundVideo.playUrl', (url) => handlers.open(url));
  register('backgroundVideo.togglePlay', () => pane.relay('togglePlay'));
  register('backgroundVideo.skipForward', () => pane.relay('skip', SKIP_FORWARD_SECONDS));
  register('backgroundVideo.skipBack', () => pane.relay('skip', -SKIP_BACK_SECONDS));
  register('backgroundVideo.nextAudioTrack', () => pane.relay('nextAudioTrack'));
  // The pane passes the new setting to this window's page, so it must be loaded.
  const ensurePane = async () => { if (!pane.isReady()) await vscode.commands.executeCommand('backgroundVideo.pane.focus'); };
  // Sets one of Background Images' switches without opening its pane, which may never have been
  // opened in this window: once layers.json is written, this window's page tells the images page.
  const setImages = async (command, value) => {
    const installed = await vscode.commands.executeCommand(command, value, { openPane: false }).then(() => true, () => false);
    // Not awaited: the shortcut is done once the settings are saved.
    if (installed) pane.relay('refreshImages').catch(() => {});
  };
  // Ctrl+Alt+S. Background Images keeps its own See-through UI, which this sets to match, so one key
  // switches both. Its own Ctrl+Alt+S binding steps aside while backgroundVideo.active is set.
  register('backgroundVideo.toggleSeeThrough', async () => {
    const value = !settings().get('seeThrough', true);
    await settings().update('seeThrough', value, vscode.ConfigurationTarget.Global);
    await ensurePane();
    await setImages('backgroundImages.setSeeThrough', value);
  });
  // Ctrl+Alt+H, the same way with Show video and Background Images' Show images. If any picture is
  // showing, both are hidden; otherwise both are shown. So the key always changes what's on screen,
  // even after Show images was turned off in its own pane.
  register('backgroundVideo.toggleShow', async () => {
    const imagesShown = await vscode.commands.executeCommand('backgroundImages.isEnabled').then((shown) => shown === true, () => false);
    const value = !((videoOpen && settings().get('show', true)) || imagesShown);
    await settings().update('show', value, vscode.ConfigurationTarget.Global);
    await ensurePane();
    await setImages('backgroundImages.setEnabled', value);
  });
  register('backgroundVideo.seek', async () => {
    const text = await vscode.window.showInputBox({
      prompt: 'Go to time (h:mm:ss, m:ss or seconds)',
      validateInput: (value) => (parseTime(value) === undefined ? 'Enter a time such as 1:02:03, 2:03 or 123.' : undefined),
    });
    const seconds = text === undefined ? undefined : parseTime(text);
    if (seconds !== undefined) await pane.relay('seek', seconds);
  });
  register('backgroundVideo.close', () => pane.relay('close'));
  register('backgroundVideo.addSource', () => library.addSource());
  register('backgroundVideo.removeSource', (node) => library.removeSource(node));
  register('backgroundVideo.refreshLibrary', () => library.refresh());
  register('backgroundVideo.uninstall', async () => {
    uninstallPlayer();
    await context.globalState.update(REMOVED_KEY, true);
    await terminalClear.releaseTerminalClear();
    // The page keeps the loaded player until it reloads, so stop its video now rather than
    // requiring a reload. A pane that isn't open has no player to stop in this window.
    const stopped = pane.isReady() && (await pane.relay('close').then(() => true, () => false));
    const message = stopped
      ? 'Background Video was removed from the editor and its video stopped. Reload to unload the player too. Opening a video adds it back.'
      : 'Background Video was removed from the editor. Reload to finish. Opening a video adds it back.';
    const choice = await vscode.window.showInformationMessage(message, 'Reload');
    if (choice) vscode.commands.executeCommand('workbench.action.reloadWindow');
  });

  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration('backgroundVideo.webdavSources')) library.refresh();
    if (event.affectsConfiguration('backgroundVideo')) pane.postSettings();
  }));

  vscode.commands.executeCommand('setContext', 'backgroundVideo.active', true);
  if (!context.globalState.get(REMOVED_KEY)) workbench.installAndOfferReload(NAME, installOptions(context));
  context.subscriptions.push(terminalClear.watchTerminalClear(reportErrors, () => !context.globalState.get(REMOVED_KEY)));
  fs.rmSync(path.join(workbench.workbenchDir(), OLD_IMAGES_FOLDER), { recursive: true, force: true });
}

module.exports = { activate, deactivate() {}, installPlayer, uninstallPlayer, playRequest, parseTime, createPaneProvider };
