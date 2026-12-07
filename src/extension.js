const vscode = require('vscode');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Library } = require('./library');
const { ImageStore, compactGroups, imageUrlProblem, normalizeGroups } = require('./images.js');
const { copyAtomically, listFiles, writeAtomically } = require('./files.js');
const { DISPLAY_KEYS, IMAGE_AREAS, PLAYER_NOT_RUNNING, SKIP_BACK_SECONDS, SKIP_FORWARD_SECONDS, withoutCredentials } = require('./common.js');

const BLOCK_START = '<!-- background-video-start -->';
const BLOCK_END = '<!-- background-video-end -->';
const BLOCK_PATTERN = /<!-- background-video-start -->[\s\S]*?<!-- background-video-end -->\n?/g;

// The editor serves files under its app root to the page, so the player lives next to
// workbench.html. The page's CSP allows same-origin scripts.
const workbenchDir = () => path.join(vscode.env.appRoot, 'out', 'vs', 'code', 'browser', 'workbench');
const playerDir = () => path.join(workbenchDir(), 'background-video');
// The page loads background images from here (see src/images.js and src/image-layers.js).
const imagesDir = () => path.join(workbenchDir(), 'background-video-images');

// Lists what the installed player directory holds, e.g. { build: '3f9c…', files: ['player.js', 'chunk-XIJOMZF5.js'] }.
const BUILD_FILE = '.build.json';
// Set by Remove Player from Editor, so activation doesn't put the player back on the next start.
const REMOVED_KEY = 'playerRemoved';

// A hash of the built player. The version alone misses a rebuild that keeps it, and then the
// old files stay installed and the browser keeps serving its cached player.js.
function buildId(directory, files) {
  const hash = crypto.createHash('sha256');
  for (const name of files) hash.update(name).update('\0').update(fs.readFileSync(path.join(directory, name))).update('\0');
  return hash.digest('hex').slice(0, 16);
}

function readInstalledBuild(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// Copies the player into the app root and adds its <script> tag to workbench.html.
// Returns true when workbench.html changed, which takes a window reload to apply.
function installPlayer(context) {
  const source = path.join(context.extensionPath, 'dist', 'player');
  const files = listFiles(source);
  const build = buildId(source, files);
  const target = playerDir();
  const buildFile = path.join(target, BUILD_FILE);
  const installed = readInstalledBuild(buildFile);
  if (installed?.build !== build) {
    for (const name of files) copyAtomically(path.join(source, name), path.join(target, name));
    // A window that hasn't reloaded still runs the previous build and imports some of its chunks
    // only when a film needs them (an AC-3 decoder, say), so that build's files stay one more round.
    // Older files go, including .version and state.json from versions before 0.4.9.
    const keep = new Set([...files, ...(installed?.files ?? []), BUILD_FILE]);
    for (const name of listFiles(target)) {
      if (!keep.has(name) && !name.endsWith('.tmp')) fs.rmSync(path.join(target, name), { force: true });
    }
    writeAtomically(buildFile, JSON.stringify({ build, files }));
  }

  const htmlFile = path.join(workbenchDir(), 'workbench.html');
  const original = fs.readFileSync(htmlFile, 'utf8');
  if (!original.includes('</html>')) throw new Error(`${htmlFile} has no </html> to add the player before`);
  const scriptUrl = `{{WORKBENCH_WEB_BASE_URL}}/out/vs/code/browser/workbench/background-video/player.js?v=${build}`;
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
  fs.rmSync(imagesDir(), { recursive: true, force: true });
}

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

// Shows failures instead of dropping them. For example, VS Code refuses every settings
// write while settings.json has a syntax error, and then Open and Close would do nothing.
async function reportErrors(action) {
  try {
    return await action();
  } catch (error) {
    console.error('background-video:', error);
    vscode.window.showErrorMessage(`Background View: ${error?.message ?? error}`);
    return undefined;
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
  // layers is what the page draws, known once the images are downloaded; until then the page keeps its own copy.
  const postSettings = () => {
    const config = settings();
    const { layers, failures } = handlers.imageState();
    post({
      type: 'settings',
      settings: {
        ...Object.fromEntries(['url', 'shortcuts', ...DISPLAY_KEYS].map((key) => [key, config.get(key)])),
        images: normalizeGroups(config.get('images')),
        layers,
        imageFailures: failures,
      },
    });
  };
  return {
    resolveWebviewView(webviewView) {
      view = webviewView;
      ready = false;
      const { webview } = webviewView;
      const paneDir = vscode.Uri.joinPath(context.extensionUri, 'dist', 'pane');
      const mediaDir = vscode.Uri.joinPath(context.extensionUri, 'media');
      webview.options = { enableScripts: true, localResourceRoots: [paneDir, mediaDir] };
      const asset = (directory, name) => webview.asWebviewUri(vscode.Uri.joinPath(directory, name)).toString();
      webview.html = fs.readFileSync(path.join(context.extensionPath, 'media', 'pane.html'), 'utf8')
        .replaceAll('{{cspSource}}', webview.cspSource)
        .replace('{{codicons}}', asset(paneDir, 'codicon.css'))
        .replace('{{style}}', asset(mediaDir, 'pane.css'))
        .replace('{{script}}', asset(paneDir, 'pane.js'));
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
        if (message.type === 'image') await handlers.changeImages(message);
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
      if (!ready) throw new Error('the Player pane didn\'t open, so this window\'s player can\'t be reached. Open the Background View side bar and try again.');
      const id = nextRelayId++;
      const answer = await settleWithin(RELAY_ANSWER_MS, { ok: false }, (resolve) => {
        relayAnswers.set(id, resolve);
        Promise.resolve(post({ type: 'relay', id, action, value })).then((delivered) => {
          if (!delivered) resolve({ ok: false, error: 'the Player pane didn\'t take the command. Open the Background View side bar and try again.' });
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

  // Opening a video or adding an image after Remove Player from Editor puts the player back.
  async function restorePlayer() {
    if (!context.globalState.get(REMOVED_KEY)) return;
    await context.globalState.update(REMOVED_KEY, false);
    installAndOfferReload();
  }

  const imageStore = new ImageStore(imagesDir, (url) => library.authorizationFor(url));
  // The last sync's result: the page's layers and the images that failed to download.
  let imageState = { layers: undefined, failures: [] };
  let imageSync = Promise.resolve();
  // Downloads what backgroundVideo.images needs, then sends the layers to this window's page through
  // the pane. Syncs run one at a time, so a second change waits for the first to finish.
  const syncImages = () => {
    imageSync = imageSync.then(() => reportErrors(async () => {
      const result = await imageStore.sync(normalizeGroups(settings().get('images')));
      const known = new Set(imageState.failures.map((failure) => failure.url));
      const fresh = result.failures.filter((failure) => !known.has(failure.url));
      imageState = result;
      pane.postSettings();
      if (fresh.length) {
        const list = fresh.map((failure) => `${failure.url} (${failure.message})`).join('; ');
        vscode.window.showWarningMessage(`Background View couldn't load ${fresh.length === 1 ? 'an image' : `${fresh.length} images`}: ${list}`);
      }
    }));
    return imageSync;
  };
  // Each change reads the groups after the previous change is saved, so two quick changes (Rotate,
  // then the interval) don't both start from the same old settings and lose the first.
  let groupUpdates = Promise.resolve();
  function updateGroups(change) {
    const update = groupUpdates.then(async () => {
      const groups = normalizeGroups(settings().get('images'));
      change(groups);
      await settings().update('images', compactGroups(groups), vscode.ConfigurationTarget.Global);
    });
    groupUpdates = update.catch(() => {});
    return update;
  }
  // Downloads the image before saving it, so a URL that isn't an image is refused at once.
  async function addImage(url, area) {
    const problem = imageUrlProblem(url);
    if (problem) throw new Error(`${problem}.`);
    const where = area ?? (await vscode.window.showQuickPick(
      Object.entries(IMAGE_AREAS).map(([value, label]) => ({ label, value })),
      { title: 'Add Background Image', placeHolder: 'Where should the image go?' },
    ))?.value;
    if (!where) return;
    await restorePlayer();
    const address = String(url).trim();
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Background View: downloading the image' },
      () => imageStore.ensure(address),
    );
    await updateGroups((groups) => {
      if (!groups[where].urls.includes(address)) groups[where].urls.push(address);
    });
  }

  const handlers = {
    async open(url) {
      const request = await playRequest(String(url ?? '').trim(), library);
      if (request.url) await restorePlayer();
      await pane.relay('open', request);
    },
    // The pane's Images controls, e.g. { action: 'remove', area: 'editor', url }.
    async changeImages({ action, area, url, value }) {
      if (!Object.hasOwn(IMAGE_AREAS, area)) return;
      if (action === 'add') return addImage(url, area);
      await updateGroups((groups) => {
        const group = groups[area];
        if (action === 'remove') group.urls = group.urls.filter((existing) => existing !== url);
        if (action === 'rotate') group.rotate = Boolean(value);
        if (action === 'interval') group.interval = Number(value);
      });
    },
    imageState: () => imageState,
    // The pane passes on this window's player status, e.g. { url, paused }.
    showStatus(status) {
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
  register('backgroundVideo.seek', async () => {
    const text = await vscode.window.showInputBox({
      prompt: 'Go to time (h:mm:ss, m:ss or seconds)',
      validateInput: (value) => (parseTime(value) === undefined ? 'Enter a time such as 1:02:03, 2:03 or 123.' : undefined),
    });
    const seconds = text === undefined ? undefined : parseTime(text);
    if (seconds !== undefined) await pane.relay('seek', seconds);
  });
  register('backgroundVideo.close', () => pane.relay('close'));
  register('backgroundVideo.addImage', async (url, area) => {
    const address = url ?? (await vscode.window.showInputBox({
      title: 'Add Background Image',
      prompt: 'Image URL (PNG, JPEG, GIF, WebP, AVIF or BMP). For a password-protected server, add it to the Library and pick the image there.',
      ignoreFocusOut: true,
      validateInput: imageUrlProblem,
    }));
    if (address) await addImage(address, area);
  });
  register('backgroundVideo.addSource', () => library.addSource());
  register('backgroundVideo.removeSource', (node) => library.removeSource(node));
  register('backgroundVideo.refreshLibrary', () => library.refresh());
  register('backgroundVideo.uninstall', async () => {
    uninstallPlayer();
    await context.globalState.update(REMOVED_KEY, true);
    // The page keeps the loaded player until it reloads, so stop its video now rather than
    // requiring a reload. A pane that isn't open has no player to stop in this window.
    const stopped = pane.isReady() && (await pane.relay('close').then(() => true, () => false));
    const message = stopped
      ? 'Background View was removed from the editor and its video stopped. Reload to unload the player and images too. Opening a video or adding an image adds it back.'
      : 'Background View was removed from the editor. Reload to finish. Opening a video or adding an image adds it back.';
    const choice = await vscode.window.showInformationMessage(message, 'Reload');
    if (choice) vscode.commands.executeCommand('workbench.action.reloadWindow');
  });

  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration('backgroundVideo.webdavSources')) library.refresh();
    // A new source's password may fix an image that failed, so sources resync the images too.
    if (event.affectsConfiguration('backgroundVideo.images') || event.affectsConfiguration('backgroundVideo.webdavSources')) {
      if (!context.globalState.get(REMOVED_KEY)) syncImages();
    } else if (event.affectsConfiguration('backgroundVideo')) pane.postSettings();
  }));

  function installAndOfferReload() {
    let changed = false;
    try {
      changed = installPlayer(context);
    } catch (error) {
      vscode.window.showErrorMessage(`Background View could not install its player into ${workbenchDir()}: ${error.message}`);
      return;
    }
    if (changed) {
      vscode.window.showInformationMessage('Background View was added to the editor. Reload to start it.', 'Reload').then((choice) => {
        if (choice) vscode.commands.executeCommand('workbench.action.reloadWindow');
      });
    }
  }
  if (!context.globalState.get(REMOVED_KEY)) {
    installAndOfferReload();
    syncImages();
  }
}

module.exports = { activate, deactivate() {}, installPlayer, uninstallPlayer, playRequest, parseTime, createPaneProvider };
