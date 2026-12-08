// The extension host's side of page-install.js: the editor's app root comes from the vscode API.
// The page script reaches the open page through the extension's pane (shared/pane/page-script.js), so
// no reload is needed; workbench.html's <script> tag covers the editor's later page loads.
const vscode = require('vscode');
const pageInstall = require('./page-install.js');

const workbenchDir = () => pageInstall.workbenchDir(vscode.env.appRoot);
// options is { source, folder, entry }, e.g. { source: '<extension>/dist/player', folder: 'background-video', entry: 'player.js' }.
const installPageScript = (options) => pageInstall.installPageScript({ appRoot: vscode.env.appRoot, ...options });
const uninstallPageScript = (folder, folders) => pageInstall.uninstallPageScript({ appRoot: vscode.env.appRoot, folder, folders });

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
      uninstallPageScript(options.folder, folders);
    },
    // What the pane is sent so it adds the script to the open page, or null when there is nothing to add.
    paneMessage: () => installed && { type: 'pageScript', path: installed.path },
    // The pane couldn't reach the page, as in VS Code Web, whose webviews are cross-origin. Then only
    // a reload runs a script that wasn't in workbench.html when the page loaded.
    paneCouldNotAdd() {
      if (!installed?.changed || reloadOffered) return;
      reloadOffered = true;
      vscode.window.showInformationMessage(`${name} was added to the editor. Reload to start it.`, 'Reload').then((choice) => {
        if (choice) vscode.commands.executeCommand('workbench.action.reloadWindow');
      });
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

module.exports = { workbenchDir, installPageScript, uninstallPageScript, createPageScript, reportErrors };
