const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const workbench = require('../../../shared/host/workbench.js');
const { loadPane } = require('../../../shared/host/pane.js');
const { writeAtomically } = require('../../../shared/host/files.js');
const { windowKey } = require('../../../shared/host/custom-colors.js');
const { SETTING_KEYS, normalizeConfig } = require('./common.js');
const { PAGE_FOLDER, CONFIG_FOLDER, COLORS_FOLDER, pageOptions } = require('./page-script.js');

const NAME = 'Background Particles';
const SECTION = 'backgroundParticles';
const reportErrors = (action) => workbench.reportErrors(NAME, action);
const settings = () => vscode.workspace.getConfiguration(SECTION);
// This window's settings, e.g. { show: true, seeThrough: true, effect: 'links', ... }.
const readConfig = () => normalizeConfig(Object.fromEntries(SETTING_KEYS.map((key) => [key, settings().get(key)])));

// Writes config to this window's file next to workbench.html, which the page reads when it loads and
// when it gets the focus. A window with no folder uses default.json.
function writeConfig(config) {
  const file = path.join(workbench.workbenchDir(), CONFIG_FOLDER, `${windowKey() ?? 'default'}.json`);
  const content = JSON.stringify(config);
  try {
    if (fs.readFileSync(file, 'utf8') === content) return;
  } catch {
    // Not written yet.
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeAtomically(file, content);
}

function activate(context) {
  let config = readConfig();
  // The page script in the editor, which Remove from Editor takes out until a setting changes again.
  const presence = workbench.createEditorPresence(context, {
    name: NAME,
    removedKey: 'pageRemoved',
    options: pageOptions(context.extensionPath),
    folders: [PAGE_FOLDER, CONFIG_FOLDER, COLORS_FOLDER],
    colorsFolder: COLORS_FOLDER,
    seeThroughOn: () => config.show && config.seeThrough,
  });
  const pageScript = presence.pageScript;

  let view = null;
  // The pane passes the settings on to this window's page.
  const postState = () => view?.webview.postMessage({ type: 'state', config });
  const postPageScript = () => {
    const message = pageScript.paneMessage();
    if (message) view?.webview.postMessage(message);
  };

  const sync = () => reportErrors(async () => {
    config = readConfig();
    vscode.commands.executeCommand('setContext', `${SECTION}.enabled`, config.show);
    await presence.seeThroughChanged();
    if (presence.isRemoved()) return;
    writeConfig(config);
    postState();
  });

  // Changes a setting for every window. After Remove from Editor this puts the page script back. The
  // change reaches this window's page through the pane, so the pane is opened if it hasn't loaded yet;
  // once loaded it stays loaded while hidden.
  async function change(key, value) {
    if (await presence.restore()) postPageScript();
    await settings().update(key, value, vscode.ConfigurationTarget.Global);
    if (!view) await vscode.commands.executeCommand(`${SECTION}.pane.focus`);
    await sync();
  }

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
        if (message.type === 'setting' && SETTING_KEYS.includes(message.key)) await change(message.key, message.value);
      }));
      webviewView.onDidDispose(() => { view = null; });
    },
  };

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(`${SECTION}.pane`, pane, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.workspace.onDidChangeConfiguration((event) => { if (event.affectsConfiguration(SECTION)) sync(); }),
  );

  const register = (id, handler) => context.subscriptions.push(vscode.commands.registerCommand(id, (...args) => reportErrors(() => handler(...args))));
  register(`${SECTION}.show`, () => change('show', true));
  register(`${SECTION}.hide`, () => change('show', false));
  // Ctrl+Alt+Shift+P. Background Images and Background Video keep their own shortcuts.
  register(`${SECTION}.toggle`, () => change('show', !config.show));
  register(`${SECTION}.toggleSeeThrough`, () => change('seeThrough', !config.seeThrough));
  register(`${SECTION}.uninstall`, async () => {
    await presence.remove();
    const choice = await vscode.window.showInformationMessage(`${NAME} was removed from the editor. Reload to finish. Changing a setting adds it back.`, 'Reload');
    if (choice) vscode.commands.executeCommand('workbench.action.reloadWindow');
  });

  sync();
}

module.exports = { activate, deactivate() {} };
