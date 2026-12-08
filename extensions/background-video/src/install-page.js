// Installs the player before the editor starts (see shared/host/install-page-cli.js).
const { installPageScript } = require('../../../shared/host/page-install.js');
const { runInstallPage } = require('../../../shared/host/install-page-cli.js');
const { playerOptions } = require('./page-script.js');

runInstallPage(({ appRoot, extensionRoot }) => installPageScript({ appRoot, ...playerOptions(extensionRoot) }), __dirname);
