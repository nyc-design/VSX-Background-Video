// The extension host's side of page-install.js: the editor's app root comes from the vscode API, and a
// change the open page can't see yet is offered as a reload. A workspace that runs each extension's
// install-page.js before the editor starts (see the root README) has the script in place already, so
// activation finds nothing to change and shows no prompt.
const vscode = require('vscode');
const pageInstall = require('./page-install.js');

const workbenchDir = () => pageInstall.workbenchDir(vscode.env.appRoot);
// options is { source, folder, entry }, e.g. { source: '<extension>/dist/player', folder: 'background-video', entry: 'player.js' }.
const installPageScript = (options) => pageInstall.installPageScript({ appRoot: vscode.env.appRoot, ...options });
const uninstallPageScript = (folder, folders) => pageInstall.uninstallPageScript({ appRoot: vscode.env.appRoot, folder, folders });

// Remove from Editor's flag, a file in the extension's global storage that install-page.js reads too.
// Earlier versions kept it in globalState under legacyKey, e.g. 'playerRemoved', which is moved once.
function removedFlag(context, legacyKey) {
  const storageDir = context.globalStorageUri.fsPath;
  if (context.globalState.get(legacyKey)) {
    pageInstall.setRemoved(storageDir, true);
    context.globalState.update(legacyKey, undefined);
  }
  return { get: () => pageInstall.isRemoved(storageDir), set: (removed) => pageInstall.setRemoved(storageDir, removed) };
}

// Installs the page script and offers a reload when workbench.html changed. name is shown, e.g. 'Background Video'.
function installAndOfferReload(name, options) {
  let changed = false;
  try {
    changed = installPageScript(options);
  } catch (error) {
    vscode.window.showErrorMessage(`${name} could not install its page script into ${workbenchDir()}: ${error.message}`);
    return;
  }
  if (changed) {
    vscode.window.showInformationMessage(`${name} was added to the editor. Reload to start it.`, 'Reload').then((choice) => {
      if (choice) vscode.commands.executeCommand('workbench.action.reloadWindow');
    });
  }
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

module.exports = { workbenchDir, installPageScript, uninstallPageScript, removedFlag, installAndOfferReload, reportErrors };
