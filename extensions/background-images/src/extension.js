const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const workbench = require('../../../shared/host/workbench.js');
const { loadPane } = require('../../../shared/host/pane.js');
const { AREAS, FITS, imageLabel } = require('./common.js');
const { StateFile, Store, effectiveState, normalizeWorkspaceState } = require('./store.js');
const { ImageCache, checkMedia, imageUrlProblem } = require('./cache.js');
const { SavedImagesView } = require('./saved-view.js');
const { windowKey } = require('../../../shared/host/custom-colors.js');
const { PAGE_FOLDER, CACHE_FOLDER, COLORS_FOLDER, pageOptions, cacheDirOf } = require('./page-script.js');

const NAME = 'Background Images';
const cacheDir = () => cacheDirOf(vscode.env.appRoot);
const reportErrors = (action) => workbench.reportErrors(NAME, action);

// A webview sends an upload's Uint8Array as a typed array, or as a plain object of its bytes on older editors.
const toBytes = (value) => (value instanceof Uint8Array ? value : new Uint8Array(value instanceof ArrayBuffer ? value : Object.values(value ?? {})));

// The file name to save a URL's image as, e.g. https://example.com/art/sunset.jpg?w=2 → 'sunset'.
const urlFileName = (url) => imageLabel({ url });

async function pickArea(title) {
  const pick = await vscode.window.showQuickPick(Object.entries(AREAS).map(([value, label]) => ({ label, value })), { title, placeHolder: 'Which area should show the image?' });
  return pick?.value;
}

function activate(context) {
  const store = new Store(context.globalStorageUri.fsPath);
  // The opened folder's own images, kept in the editor's storage for that folder. A window with no
  // folder has none and shows the default images.
  const workspaceStore = context.storageUri ? new StateFile(context.storageUri.fsPath, normalizeWorkspaceState) : null;
  // What this window shows: the default state, with the workspace's own areas in place of the default ones.
  const readState = () => effectiveState(store.read(), workspaceStore?.read());
  let state = readState();
  // The page script in the editor, which Remove from Editor takes out until the images change again.
  const presence = workbench.createEditorPresence(context, {
    name: NAME,
    removedKey: 'pageRemoved',
    options: pageOptions(context.extensionPath),
    folders: [PAGE_FOLDER, CACHE_FOLDER, COLORS_FOLDER],
    colorsFolder: COLORS_FOLDER,
    seeThroughOn: () => state.enabled && state.seeThrough,
  });
  const pageScript = presence.pageScript;
  const cache = new ImageCache(cacheDir, store);
  // The last sync's result: the page's layers and the images that couldn't be fetched.
  let synced = { layers: null, failures: [], sources: {} };
  const savedView = new SavedImagesView(store, () => state);

  let view = null;
  const postState = () => view?.webview.postMessage({ type: 'state', state, layers: synced.layers, failures: synced.failures, sources: synced.sources });
  // The pane adds the page script to the open page, then sends it the layers again.
  const postPageScript = () => {
    const message = pageScript.paneMessage();
    if (message) view?.webview.postMessage(message);
  };

  // Fetches what the state needs into the editor's image folder and sends the layers to this window's
  // page through the pane. Syncs run one at a time, so a second change waits for the first to finish.
  let syncing = Promise.resolve();
  const sync = () => {
    syncing = syncing.then(() => reportErrors(async () => {
      const defaults = store.read();
      state = effectiveState(defaults, workspaceStore?.read());
      vscode.commands.executeCommand('setContext', 'backgroundImages.enabled', state.enabled);
      savedView.refresh();
      await presence.seeThroughChanged();
      if (presence.isRemoved()) return;
      const result = await cache.sync(state, defaults, windowKey());
      const known = new Set(synced.failures.map((failure) => JSON.stringify(failure.image)));
      const fresh = result.failures.filter((failure) => !known.has(JSON.stringify(failure.image)));
      synced = result;
      postState();
      if (fresh.length) {
        const list = fresh.map((failure) => `${imageLabel(failure.image)} (${failure.message})`).join('; ');
        vscode.window.showWarningMessage(`${NAME} couldn't load ${fresh.length === 1 ? 'an image' : `${fresh.length} images`}: ${list}`);
      }
    }));
    return syncing;
  };

  // Changing images after Remove from Editor puts the page script back. A change reaches this window's
  // page through the pane, so the pane is opened if it hasn't loaded yet; once loaded it stays loaded
  // while hidden.
  async function beforeChange() {
    if (await presence.restore()) postPageScript();
    if (!view) await vscode.commands.executeCommand('backgroundImages.pane.focus');
  }
  // Changes what every window shows: Show images, See-through UI or a saved file's name.
  async function change(update) {
    await beforeChange();
    await store.update(update);
    await sync();
  }
  // Changes one area's list or look with update(group), in the workspace's own state when the
  // workspace has its own images there, and in the default state otherwise.
  const storeOf = (area) => (state.areas[area].own ? workspaceStore : store);
  async function changeArea(area, update) {
    await beforeChange();
    await storeOf(area).update((next) => update(next.areas[area]));
    await sync();
  }
  // Switches an area between the workspace's own images and the default ones. The first time, the
  // workspace's list starts as a copy of the default one, so the window looks the same until it is edited.
  // reset copies the default list, opacity, fit and rotation over a list the workspace already has.
  async function setOwn(area, own, reset = false) {
    if (!workspaceStore) return;
    const defaults = store.read().areas[area];
    await beforeChange();
    await workspaceStore.update((next) => {
      next.areas[area] = { ...(own && (reset || !next.areas[area].images.length) ? structuredClone(defaults) : next.areas[area]), own };
    });
    await sync();
  }
  // Starts the workspace's own list over from the default one, after asking, because its images leave the list.
  async function resetOwn(area) {
    if (!state.areas[area].own) return;
    const choice = await vscode.window.showWarningMessage(`Replace this workspace's ${AREAS[area]} images with the default list? Its own list, opacity, fit and rotation are lost. Saved files are kept.`, { modal: true }, 'Reset');
    if (choice === 'Reset') await setOwn(area, true, true);
  }
  // Adds one of the workspace's own images to the area's default list, which every other window shows.
  async function addToDefault(area, index) {
    const image = state.areas[area].own && state.areas[area].images[index];
    if (!image) return;
    await store.update((next) => {
      const images = next.areas[area].images;
      if (!images.some((existing) => existing.url === image.url && existing.saved === image.saved)) images.push(image);
    });
    await sync();
  }

  // Fetches the image first, so a URL that isn't an image is refused before it is added.
  async function addUrl(url, area) {
    const problem = imageUrlProblem(url);
    if (problem) throw new Error(`${problem}.`);
    const where = area ?? (await pickArea('Add Background Image'));
    if (!where) return;
    const image = { url: String(url).trim() };
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `${NAME}: downloading the image` }, () => cache.ensure(image));
    await changeArea(where, (group) => {
      if (!group.images.some((existing) => existing.url === image.url)) group.images.push(image);
    });
  }

  // Keeps a copy of a URL's image in the saved folder, so it shows in every workspace even if the URL goes away.
  async function saveImage(area, index) {
    const image = state.areas[area]?.images[index];
    if (!image || image.saved) return;
    const cached = await cache.ensure(image);
    const name = store.saveFile(fs.readFileSync(path.join(cacheDir(), cached)), urlFileName(image.url), path.extname(cached).slice(1));
    const useSaved = (next) => {
      for (const group of Object.values(next.areas)) {
        for (const existing of group.images) if (existing.url === image.url && !existing.saved) existing.saved = name;
      }
    };
    await beforeChange();
    await store.update(useSaved);
    await workspaceStore?.update(useSaved);
    await sync();
  }

  // Saves an uploaded file for every workspace and adds it to the area.
  async function upload({ area, name, bytes }) {
    try {
      if (!Object.hasOwn(AREAS, area)) throw new Error('that area doesn\'t exist');
      const data = toBytes(bytes);
      const saved = store.saveFile(data, name, await checkMedia(data));
      await changeArea(area, (group) => { group.images.push({ saved }); });
      view?.webview.postMessage({ type: 'uploaded', name });
    } catch (error) {
      view?.webview.postMessage({ type: 'uploaded', name, error: error.message });
    }
  }

  // The pane's controls, e.g. { action: 'remove', area: 'editor', index: 2 } or { action: 'enabled', value: false }.
  async function handlePaneChange({ action, area, value, index, url }) {
    if (action === 'enabled') return change((next) => { next.enabled = Boolean(value); });
    if (action === 'seeThrough') return change((next) => { next.seeThrough = Boolean(value); });
    if (!Object.hasOwn(AREAS, area)) return undefined;
    if (action === 'add') return addUrl(url, area);
    if (action === 'save') return saveImage(area, Number(index));
    if (action === 'own') return setOwn(area, Boolean(value));
    if (action === 'resetOwn') return resetOwn(area);
    if (action === 'addToDefault') return addToDefault(area, Number(index));
    return changeArea(area, (group) => {
      if (action === 'remove') {
        group.images.splice(Number(index), 1);
        // Removing an image above the current one keeps the current one.
        if (Number(index) < group.current) group.current -= 1;
      }
      if (action === 'current') group.current = Number(index);
      if (action === 'opacity') group.opacity = Number(value);
      if (action === 'fit' && Object.hasOwn(FITS, value)) group.fit = value;
      if (action === 'rotate') group.rotate = Boolean(value);
      if (action === 'interval') group.interval = Number(value);
    });
  }

  const syncIfChanged = () => { if (JSON.stringify(readState()) !== JSON.stringify(state)) sync(); };

  const pane = {
    resolveWebviewView(webviewView) {
      view = webviewView;
      loadPane(context, webviewView.webview);
      webviewView.webview.onDidReceiveMessage((message) => reportErrors(async () => {
        if (message.type === 'ready') {
          postPageScript();
          postState();
        }
        if (message.type === 'pageSilent') pageScript.pageIsSilent();
        if (message.type === 'change') await handlePaneChange(message);
        if (message.type === 'upload') await upload(message);
      }));
      webviewView.onDidDispose(() => { view = null; });
    },
  };

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('backgroundImages.pane', pane, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.createTreeView('backgroundImages.saved', { treeDataProvider: savedView }),
    // Another window changed the default state, the saved folder or this workspace's state.
    store.watch(() => {
      savedView.refresh();
      syncIfChanged();
    }),
    ...(workspaceStore ? [workspaceStore.watch(syncIfChanged)] : []),
    // A shared folder may not report another machine's writes (see StateFile.watch), so the state is
    // also read when the window gets the focus, which is when the user looks at it.
    vscode.window.onDidChangeWindowState((windowState) => {
      if (!windowState.focused) return;
      savedView.refresh();
      syncIfChanged();
    }),
  );

  const register = (id, handler) => context.subscriptions.push(vscode.commands.registerCommand(id, (...args) => reportErrors(() => handler(...args))));
  register('backgroundImages.show', () => change((next) => { next.enabled = true; }));
  register('backgroundImages.hide', () => change((next) => { next.enabled = false; }));
  // Ctrl+Alt+Shift+H and Ctrl+Alt+Shift+S; Background Video keeps Ctrl+Alt+H and Ctrl+Alt+S for its own.
  register('backgroundImages.toggle', () => change((next) => { next.enabled = !next.enabled; }));
  register('backgroundImages.toggleSeeThrough', () => change((next) => { next.seeThrough = !next.seeThrough; }));
  register('backgroundImages.addUrl', async () => {
    const url = await vscode.window.showInputBox({
      title: 'Add Background Image',
      prompt: 'Image or short video URL (PNG, JPEG, GIF, WebP, AVIF, BMP, MP4, MOV or WebM). To add a file from your computer, use Upload in the Background Images view.',
      ignoreFocusOut: true,
      validateInput: imageUrlProblem,
    });
    if (url) await addUrl(url);
  });
  register('backgroundImages.addSavedToArea', async (file) => {
    const where = file && (await pickArea(`Show ${file.name}`));
    if (where) await changeArea(where, (group) => { group.images.push({ saved: file.name }); });
  });
  register('backgroundImages.renameSaved', async (file) => {
    if (!file) return;
    const wanted = await vscode.window.showInputBox({ title: 'Rename Saved Image', value: path.parse(file.name).name, ignoreFocusOut: true });
    if (!wanted) return;
    await store.renameSaved(file.name, wanted, workspaceStore ? [workspaceStore] : []);
    await sync();
  });
  register('backgroundImages.deleteSaved', async (file) => {
    if (!file) return;
    const choice = await vscode.window.showWarningMessage(`Delete ${file.name} for every workspace? Areas showing it lose it, unless it was saved from a URL, which they show again.`, { modal: true }, 'Delete');
    if (choice !== 'Delete') return;
    await store.deleteSaved(file.name, workspaceStore ? [workspaceStore] : []);
    await sync();
  });
  register('backgroundImages.uninstall', async () => {
    await presence.remove();
    const choice = await vscode.window.showInformationMessage(`${NAME} was removed from the editor. Reload to finish. Changing the images adds it back.`, 'Reload');
    if (choice) vscode.commands.executeCommand('workbench.action.reloadWindow');
  });

  sync();
}

module.exports = { activate, deactivate() {} };
