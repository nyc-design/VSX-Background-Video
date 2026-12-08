// Where the page script and the pictures go in the editor, used by activation (extension.js) and by
// install-page.js.
const path = require('node:path');
const { workbenchDir } = require('../../../shared/host/page-install.js');

// The page script's folder and the images' folder, both next to workbench.html.
const PAGE_FOLDER = 'background-images';
const CACHE_FOLDER = 'background-images-cache';
// extensionRoot is the installed extension's folder.
const pageOptions = (extensionRoot) => ({ source: path.join(extensionRoot, 'dist', 'page'), folder: PAGE_FOLDER, entry: 'page.js' });
const cacheDirOf = (appRoot) => path.join(workbenchDir(appRoot), CACHE_FOLDER);

module.exports = { PAGE_FOLDER, CACHE_FOLDER, pageOptions, cacheDirOf };
