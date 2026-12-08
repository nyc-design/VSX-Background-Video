// Where the page script and the pictures go in the editor.
const path = require('node:path');
const { workbenchDir } = require('../../../shared/host/page-install.js');

// The page script's folder and the images' folder, both next to workbench.html.
const PAGE_FOLDER = 'background-images';
const CACHE_FOLDER = 'background-images-cache';
// Each window's custom color keys, which See-through UI keeps (shared/host/custom-colors.js).
const COLORS_FOLDER = 'background-images-colors';
// extensionRoot is the installed extension's folder.
const pageOptions = (extensionRoot) => ({ source: path.join(extensionRoot, 'dist', 'page'), folder: PAGE_FOLDER, entry: 'page.js' });
const cacheDirOf = (appRoot) => path.join(workbenchDir(appRoot), CACHE_FOLDER);

module.exports = { PAGE_FOLDER, CACHE_FOLDER, COLORS_FOLDER, pageOptions, cacheDirOf };
