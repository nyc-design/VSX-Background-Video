// Where the player goes in the editor.
const path = require('node:path');
const { WORKER_POLICY } = require('./common.js');

// The player lives in this folder next to workbench.html (see shared/host/page-install.js).
const PLAYER_FOLDER = 'background-video';
// 0.7.0 previews kept background images in background-video-images; Background Images owns them now,
// so activation removes that folder and Remove Player from Editor removes it too.
const OLD_IMAGES_FOLDER = 'background-video-images';
// Each window's custom color keys, which See-through UI keeps (shared/host/custom-colors.js).
const COLORS_FOLDER = 'background-video-colors';
// extensionRoot is the installed extension's folder.
const playerOptions = (extensionRoot) => ({ source: path.join(extensionRoot, 'dist', 'player'), folder: PLAYER_FOLDER, entry: 'player.js', trustedTypesPolicy: WORKER_POLICY });

module.exports = { PLAYER_FOLDER, OLD_IMAGES_FOLDER, COLORS_FOLDER, playerOptions };
