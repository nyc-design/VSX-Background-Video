// Background Images in the workbench page. Every window shows the same images: the extension writes
// layers.json next to this script (see cache.js), and the page learns of a change in three ways:
//  - this window's pane passes it on at once;
//  - a page that hears of one saves it to localStorage, and the browser tells its other windows;
//  - the page reads layers.json again when the tab or window comes back, which covers a change made
//    in another browser or workspace while this one was in the background.
// Nothing here runs on a timer, except one per rotating area (see layers.js).
import { PANE_SOURCE } from './common.js';
import { LAYERS_URL, createImageLayers } from './layers.js';
import { joinStage } from '../../../shared/page/stage.js';
import { isOwnPane } from '../../../shared/frames.js';

// The workbench gives each webview host iframe a URL with ?extensionId=<this id> (set by build.mjs).
const EXTENSION_ID = __EXTENSION_ID__;
const STORAGE_KEY = 'background-images:layers';
// layers.json is read again at most this often, however often focus comes back.
const REFETCH_MS = 2000;

const images = createImageLayers();
const stage = joinStage('images');
let current = '';

// Shows config, e.g. { opacity: 0.4, areas: { editor: { files: [...], fit: 'cover', ... } } }, if it is new.
function apply(config, save) {
  const text = JSON.stringify(config);
  if (text === current) return;
  current = text;
  if (save) localStorage.setItem(STORAGE_KEY, text);
  const covered = images.update(config);
  stage.update({ behind: covered.size > 0, covered });
}

let fetchedAt = 0;
function fetchLayers() {
  if (Date.now() - fetchedAt < REFETCH_MS) return;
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
window.addEventListener('focus', fetchLayers);
document.addEventListener('visibilitychange', () => { if (!document.hidden) fetchLayers(); });
// The layers hold file names and display values only, so any of this extension's panes may send them.
window.addEventListener('message', (event) => {
  const message = event.data;
  if (message?.source !== PANE_SOURCE || !message.layers || !event.source || !isOwnPane(event.source, EXTENSION_ID)) return;
  apply(message.layers, true);
});
