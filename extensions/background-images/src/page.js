// Background Images in the workbench page. Every window shows the same images: the extension writes
// layers.json next to this script (see cache.js), and the page learns of a change in three ways:
//  - this window's pane passes it on at once;
//  - a page that hears of one saves it to localStorage, and the browser tells its other windows;
//  - the page reads layers.json again when the tab or window comes back, which covers a change made
//    in another browser or workspace while this one was in the background.
// Nothing here runs on a timer, except one per rotating area, and a playing video draws its frames
// (see layers.js). A video this browser can't play is reported to the pane that last sent layers.
import { PAGE_SOURCE, PANE_SOURCE } from './common.js';
import { LAYERS_URL, createImageLayers } from './layers.js';
import { REFRESH_IMAGES_EVENT, joinStage } from '../../../shared/page/stage.js';
import { isOwnPane } from '../../../shared/frames.js';

// The workbench gives each webview host iframe a URL with ?extensionId=<this id> (set by build.mjs).
const EXTENSION_ID = __EXTENSION_ID__;
const STORAGE_KEY = 'background-images:layers';
// layers.json is read again at most this often, however often focus comes back.
const REFETCH_MS = 2000;

const stage = joinStage('images');
// The pane that last sent layers, the video files this browser couldn't play, and the file each area
// shows, e.g. { editor: '3f9c0a1be2d47781.jpg' }. The page may find these before any pane has sent
// layers (from the cached ones), so each pane that sends hears them all.
let pane = null;
const unplayable = new Set();
const showing = {};
const reportToPane = () => pane?.postMessage({ source: PAGE_SOURCE, unplayable: [...unplayable], showing }, '*');
const images = createImageLayers({
  onUnplayable: (file) => {
    unplayable.add(file);
    reportToPane();
  },
  onShown: (area, file) => {
    showing[area] = file;
    reportToPane();
  },
});
let current = '';

// Shows config, e.g. { opacity: 0.4, areas: { editor: { files: [...], fit: 'cover', ... } } }, if it is new.
function apply(config, save) {
  const text = JSON.stringify(config);
  if (text === current) return;
  current = text;
  if (save) localStorage.setItem(STORAGE_KEY, text);
  const covered = images.update(config);
  // With See-through UI off the pictures are drawn over the UI, so the theme stays as it is.
  stage.update({ behind: config.seeThrough !== false && covered.size > 0, covered });
}

let fetchedAt = 0;
function fetchLayers({ force = false } = {}) {
  if (!force && Date.now() - fetchedAt < REFETCH_MS) return;
  fetchedAt = Date.now();
  fetch(LAYERS_URL, { cache: 'no-cache' })
    .then((response) => (response.ok ? response.json() : null))
    .then((config) => { if (config) apply(config, true); })
    .catch(() => {});
}

try {
  const cached = localStorage.getItem(STORAGE_KEY);
  if (cached) apply(JSON.parse(cached), false);
} catch {
  // Wait for layers.json.
}
fetchLayers();

window.addEventListener('storage', (event) => {
  if (event.key !== STORAGE_KEY || !event.newValue) return;
  try {
    apply(JSON.parse(event.newValue), false);
  } catch {
    // Ignore a malformed value.
  }
});
window.addEventListener('focus', () => fetchLayers());
window.addEventListener(REFRESH_IMAGES_EVENT, () => fetchLayers({ force: true }));
document.addEventListener('visibilitychange', () => { if (!document.hidden) fetchLayers(); });
// The layers hold file names and display values only, so any of this extension's panes may send them.
window.addEventListener('message', (event) => {
  const message = event.data;
  if (message?.source !== PANE_SOURCE || !message.layers || !event.source || !isOwnPane(event.source, EXTENSION_ID)) return;
  const newPane = pane !== event.source;
  pane = event.source;
  apply(message.layers, true);
  if (newPane) reportToPane();
});
