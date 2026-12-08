// Installs the page script before the editor starts (see shared/host/install-page-cli.js), and fetches
// the pictures into the editor's image folder, which a new workspace's editor doesn't have yet.
const { installPageScript } = require('../../../shared/host/page-install.js');
const { runInstallPage } = require('../../../shared/host/install-page-cli.js');
const { pageOptions, cacheDirOf } = require('./page-script.js');
const { Store } = require('./store.js');
const { ImageCache } = require('./cache.js');

runInstallPage(async ({ appRoot, storageDir, extensionRoot }) => {
  installPageScript({ appRoot, ...pageOptions(extensionRoot) });
  const store = new Store(storageDir);
  const { failures } = await new ImageCache(() => cacheDirOf(appRoot), store).sync(store.read());
  for (const { image, message } of failures) console.error(`couldn't load ${image.url ?? image.saved}: ${message}`);
}, __dirname);
