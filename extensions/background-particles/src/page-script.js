// Where the page script and this window's settings go in the editor.
const path = require('node:path');
const { WORKER_POLICY } = require('./common.js');

// The page script's folder, next to workbench.html. Installing a new build replaces its files.
const PAGE_FOLDER = 'background-particles';
// Each window's settings, <window key>.json (default.json for a window with no folder), which the page reads.
// They live in their own folder because the page script's folder is rewritten on each install.
const CONFIG_FOLDER = 'background-particles-config';
// Each window's custom color keys, which See-through UI keeps (shared/host/custom-colors.js).
const COLORS_FOLDER = 'background-particles-colors';
// extensionRoot is the installed extension's folder.
const pageOptions = (extensionRoot) => ({ source: path.join(extensionRoot, 'dist', 'page'), folder: PAGE_FOLDER, entry: 'page.js', trustedTypesPolicy: WORKER_POLICY });

module.exports = { PAGE_FOLDER, CONFIG_FOLDER, COLORS_FOLDER, pageOptions };
