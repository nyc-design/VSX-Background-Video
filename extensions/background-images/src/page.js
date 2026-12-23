// Background Images in the workbench page. The extension writes what this window shows to
// layers/<window key>.json next to this script, and what a window shows by default to layers.json
// (see cache.js). The page learns of a change in three ways:
//  - this window's pane passes it on at once;
//  - a page that hears of one saves it to localStorage, and the browser tells its other windows on the same folder;
//  - the page reads its layers file again when the tab or window comes back, which covers a change made
//    in another browser or editor while this one was in the background.
// Nothing here runs on a timer, except one per rotating area, and a playing video draws its frames
// (see layers.js). A video this browser can't play is reported to the pane that last sent layers.
// A floating window ("Move Editor into New Window") allows no scripts, so this page draws its layers too.
import { PAGE_SOURCE, PANE_SOURCE } from './common.js';
import { IMAGE_BASE, createImageLayers } from './layers.js';
import { createSeeThrough } from '../../../shared/page/see-through.js';
import { watchFloatingWindows } from '../../../shared/page/floating-windows.js';
import { isOwnPane } from '../../../shared/frames.js';
import { resolveWindowKey } from '../../../shared/page/window-key.js';

// The workbench gives each webview host iframe a URL with ?extensionId=<this id> (set by build.mjs).
const EXTENSION_ID = __EXTENSION_ID__;
// The layers file is read again at most this often, however often focus comes back.
const REFETCH_MS = 2000;
// The extension reads its state again when the window gets the focus, and may write the layers file a
// moment after the page has read it, so the page reads it once more this long after.
const SECOND_READ_MS = 1500;

// Watched before anything is awaited, so a floating window opened while this script starts isn't missed.
const floatingWindows = watchFloatingWindows();

// The window's own layers file, and the default one for a window with no folder or whose extension
// hasn't written its file yet. The cached copy is kept per window too.
const windowKey = await resolveWindowKey();
const LAYERS_URLS = [...(windowKey ? [new URL(`layers/${windowKey}.json`, IMAGE_BASE)] : []), new URL('layers.json', IMAGE_BASE)];
const STORAGE_KEY = `background-images:layers${windowKey ? `:${windowKey}` : ''}`;

const seeThrough = createSeeThrough('images', new URL('../background-images-colors/', import.meta.url));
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
    updateFloating();
  },
});
// The config shown, and the same as JSON, so an unchanged one does nothing.
let shown = null;
let current = '';

// Each floating window's layers. They show the files this window shows and never rotate by themselves,
// so every window changes picture together and only this one keeps a timer.
const floatingLayers = new Set();
function updateFloating() {
  if (!floatingLayers.size || !shown) return;
  const areas = Object.fromEntries(Object.entries(shown.areas ?? {}).map(([area, group]) => [area, { ...group, current: showing[area] ?? group.current, rotate: false }]));
  for (const layers of floatingLayers) layers.update({ ...shown, areas });
}
floatingWindows.onOpen((target) => {
  const layers = createImageLayers({ target, onUnplayable: () => {}, onShown: () => {} });
  floatingLayers.add(layers);
  updateFloating();
  const removeFilters = seeThrough.addWindow(target);
  return () => {
    floatingLayers.delete(layers);
    layers.remove();
    removeFilters();
  };
});

// Shows config, e.g. { opacity: 0.4, areas: { editor: { files: [...], fit: 'cover', ... } } }, if it is new.
function apply(config, save) {
  const text = JSON.stringify(config);
  if (text === current) return;
  current = text;
  shown = config;
  if (save) localStorage.setItem(STORAGE_KEY, text);
  const covered = images.update(config);
  updateFloating();
  // With See-through UI off the pictures are drawn over the UI, so the theme stays as it is.
  seeThrough.set(config.seeThrough !== false, covered);
}

// Reads the first layers file that exists and shows it.
async function readLayers() {
  for (const url of LAYERS_URLS) {
    try {
      const response = await fetch(url, { cache: 'no-cache' });
      if (!response.ok) continue;
      apply(await response.json(), true);
      return;
    } catch {
      // Try the next file; the layers on screen stay.
    }
  }
}
let fetchedAt = 0;
let secondRead = null;
function fetchLayers() {
  if (Date.now() - fetchedAt < REFETCH_MS) return;
  fetchedAt = Date.now();
  readLayers();
  clearTimeout(secondRead);
  secondRead = setTimeout(readLayers, SECOND_READ_MS);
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
document.addEventListener('visibilitychange', () => { if (!document.hidden) fetchLayers(); });
// The layers hold file names and display values only, so any of this extension's panes may send them.
window.addEventListener('message', (event) => {
  const message = event.data;
  const greets = message?.action === 'hello';
  if (message?.source !== PANE_SOURCE || (!message.layers && !greets) || !event.source || !isOwnPane(event.source, EXTENSION_ID)) return;
  const newPane = pane !== event.source;
  pane = event.source;
  if (message.layers) apply(message.layers, true);
  // A pane that can't see this page (VS Code Web, the desktop app) greets it to learn that the script runs.
  if (newPane || greets) reportToPane();
});
