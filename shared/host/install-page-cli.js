// The command line of each extension's install-page.js, which the workspace's start-up runs before the
// editor starts, so the editor's first page load already runs the page script:
//   node dist/install-page.js --app-root <editor app root> --user-data-dir <editor user data dir>
// e.g. --app-root /opt/code-server/lib/code-server-4.146.0/lib/vscode --user-data-dir ~/.local/share/code-server
// It does nothing after Remove from Editor, and exits non-zero with a message when it fails.
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { isRemoved } = require('./page-install.js');

// install({ appRoot, storageDir, extensionRoot }) installs the page script; storageDir is the
// extension's global storage folder, the same one context.globalStorageUri names at activation.
// scriptDir is the calling script's folder (dist in the VSIX, src in the repo), one below the extension's.
async function runInstallPage(install, scriptDir) {
  const extensionRoot = path.join(scriptDir, '..');
  const { publisher, name } = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'package.json'), 'utf8'));
  const id = `${publisher}.${name}`;
  try {
    const { values } = parseArgs({ options: { 'app-root': { type: 'string' }, 'user-data-dir': { type: 'string' } } });
    if (!values['app-root'] || !values['user-data-dir']) throw new Error('usage: install-page.js --app-root <dir> --user-data-dir <dir>');
    const storageDir = path.join(values['user-data-dir'], 'User', 'globalStorage', id);
    if (isRemoved(storageDir)) return console.log(`${id}: removed from the editor; not installing`);
    await install({ appRoot: values['app-root'], storageDir, extensionRoot });
    console.log(`${id}: page script installed`);
  } catch (error) {
    console.error(`${id}: ${error?.message ?? error}`);
    process.exitCode = 1;
  }
}

module.exports = { runInstallPage };
