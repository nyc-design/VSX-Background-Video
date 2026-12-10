// The extension host's side of page-install.js: the editor's app root comes from the vscode API.
// The page script reaches the open page through the extension's pane (shared/pane/page-script.js), so
// no reload is needed; workbench.html's <script> tag covers the editor's later page loads.
const path = require('node:path');
const vscode = require('vscode');
const pageInstall = require('./page-install.js');
const terminalClear = require('./terminal-clear.js');
const { watchCustomColors } = require('./custom-colors.js');

const workbenchDir = () => pageInstall.workbenchDir(vscode.env.appRoot);
// options is { source, folder, entry }, e.g. { source: '<extension>/dist/player', folder: 'background-video', entry: 'player.js' }.
const installPageScript = (options) => pageInstall.installPageScript({ appRoot: vscode.env.appRoot, ...options });
// options is the same object; folders are removed with the script, e.g. ['background-images', 'background-images-cache'].
const uninstallPageScript = (options, folders) => pageInstall.uninstallPageScript({ appRoot: vscode.env.appRoot, ...options, folders });

// One extension's page script. name is shown, e.g. 'Background Video'; folders are removed with it,
// e.g. ['background-images', 'background-images-cache'].
function createPageScript(name, options, folders) {
  // The last install's { changed, path }, or null when it isn't installed.
  let installed = null;
  let reloadOffered = false;
  return {
    install() {
      try {
        installed = installPageScript(options);
      } catch (error) {
        installed = null;
        vscode.window.showErrorMessage(`${name} could not install its page script into ${workbenchDir()}: ${error.message}`);
      }
    },
    remove() {
      installed = null;
      uninstallPageScript(options, folders);
    },
    // What the pane is sent so it adds the script to the open page, or null when there is nothing to add.
    paneMessage: () => installed && { type: 'pageScript', path: installed.path },
    // The pane couldn't add the script to the page, as in VS Code Web and the desktop app, whose
    // webviews are cross-origin, and the page didn't answer the pane, so no build of the script runs
    // there. Only a reload starts it. A page that runs the build before an update answers, and is left alone.
    pageIsSilent() {
      if (!installed || reloadOffered) return;
      reloadOffered = true;
      vscode.window.showInformationMessage(`${name} isn't running in this window yet. Reload the window to start it.`, 'Reload').then((choice) => {
        if (choice) vscode.commands.executeCommand('workbench.action.reloadWindow');
      });
    },
  };
}

// One extension's place in the editor: its page script, this window's custom color keys and the clear
// terminal, which Remove from Editor takes out together and the next use puts back.
// removedKey names the globalState flag, e.g. 'playerRemoved'; colorsFolder is e.g. 'background-video-colors';
// seeThroughOn() tells whether the extension's See-through UI is on.
function createEditorPresence(context, { name, removedKey, options, folders, colorsFolder, seeThroughOn }) {
  const report = (action) => reportErrors(name, action);
  const isRemoved = () => context.globalState.get(removedKey, false);
  const pageScript = createPageScript(name, options, folders);
  const customColors = watchCustomColors(path.join(workbenchDir(), colorsFolder), () => !isRemoved(), report);
  const terminal = terminalClear.watchTerminalClear(report, () => !isRemoved() && seeThroughOn());
  context.subscriptions.push(customColors, terminal);
  if (!isRemoved()) pageScript.install();
  return {
    pageScript,
    isRemoved,
    // Call when seeThroughOn() may have changed.
    seeThroughChanged: () => terminal.update(),
    // Puts everything back after Remove from Editor. Returns whether there was anything to put back.
    async restore() {
      if (!isRemoved()) return false;
      await context.globalState.update(removedKey, false);
      pageScript.install();
      customColors.write();
      await terminal.update();
      return true;
    },
    async remove() {
      pageScript.remove();
      await context.globalState.update(removedKey, true);
      await terminal.update();
    },
  };
}

// Shows failures instead of dropping them. For example, VS Code refuses every settings
// write while settings.json has a syntax error, and then a command would do nothing.
async function reportErrors(name, action) {
  try {
    return await action();
  } catch (error) {
    console.error(`${name}:`, error);
    vscode.window.showErrorMessage(`${name}: ${error?.message ?? error}`);
    return undefined;
  }
}

module.exports = { workbenchDir, installPageScript, uninstallPageScript, createPageScript, createEditorPresence, reportErrors };
