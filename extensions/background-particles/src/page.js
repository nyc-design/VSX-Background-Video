// Background Particles in the workbench page. The extension writes this window's settings to
// background-particles-config/<window key>.json next to this script (see extension.js). The page learns of
// a change in three ways, as Background Images' page does:
//  - this window's pane passes it on at once;
//  - a page that hears of one saves it to localStorage, and the browser tells its other windows on the same folder;
//  - the page reads its file again when the tab or window comes back.
// With the particles off, nothing runs and tsParticles isn't loaded.
import { PAGE_SOURCE, PANE_SOURCE, normalizeConfig, particleOptions } from './common.js';
import { createSeeThrough } from '../../../shared/page/see-through.js';
import { Z_INDEX } from '../../../shared/page/z-index.js';
import { isOwnPane } from '../../../shared/frames.js';
import { resolveWindowKey } from '../../../shared/page/window-key.js';

// The workbench gives each webview host iframe a URL with ?extensionId=<this id> (set by build.mjs).
const EXTENSION_ID = __EXTENSION_ID__;
// The settings file is read again at most this often, however often focus comes back.
const REFETCH_MS = 2000;
// The extension host may write the file a moment after the page read it, so the page reads it once more this long after.
const SECOND_READ_MS = 1500;
// The tsParticles container's id, which is also the layer's.
const LAYER_ID = 'background-particles';
// See-through UI clears the whole window, because the particles cover all of it.
const FULL_WINDOW = new Set(['fullscreen']);

const windowKey = (await resolveWindowKey()) ?? 'default';
const CONFIG_URL = new URL(`../background-particles-config/${windowKey}.json`, import.meta.url);
const STORAGE_KEY = `background-particles:config:${windowKey}`;
const seeThrough = createSeeThrough('particles', new URL('../background-particles-colors/', import.meta.url));

// The layer the particles draw in; the canvas tsParticles makes inside it takes no clicks either.
let layer = null;
let container = null;
// The settings shown and the tsParticles options they gave, as JSON, so an unchanged one does nothing.
let shownConfig = '';
let shownOptions = '';
// Counts loads, so a load that finishes after a newer change is thrown away.
let loads = 0;

function stop() {
  loads += 1;
  container?.destroy();
  container = null;
  layer?.remove();
  layer = null;
  shownOptions = '';
}

async function start(config) {
  if (!layer) {
    layer = document.createElement('div');
    layer.id = LAYER_ID;
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;';
    document.body.append(layer);
  }
  // Show, see-through and opacity change the layer only, so the particles keep their places.
  Object.assign(layer.style, { zIndex: config.seeThrough ? Z_INDEX.particles : Z_INDEX.overParticles, opacity: String(config.opacity) });
  const options = JSON.stringify(particleOptions(config));
  if (options === shownOptions) return;
  shownOptions = options;
  const load = ++loads;
  const { particlesEngine } = await import('./engine.js');
  const engine = await particlesEngine();
  if (load !== loads) return;
  // A load with the same id replaces the container before it.
  const loaded = await engine.load({ id: LAYER_ID, element: layer, options: JSON.parse(options) });
  if (load === loads) container = loaded ?? null;
  else if (loaded && !loaded.destroyed) loaded.destroy();
}

// Shows raw settings, e.g. { show: true, effect: 'snow', ... }, if they changed.
function apply(raw, save) {
  const config = normalizeConfig(raw);
  const text = JSON.stringify(config);
  if (text === shownConfig) return;
  shownConfig = text;
  if (save) localStorage.setItem(STORAGE_KEY, text);
  // With See-through UI off the particles are drawn over the UI, so the theme stays as it is.
  seeThrough.set(config.show && config.seeThrough, FULL_WINDOW);
  if (config.show) start(config);
  else stop();
}

async function readConfig() {
  try {
    const response = await fetch(CONFIG_URL, { cache: 'no-cache' });
    if (response.ok) apply(await response.json(), true);
  } catch {
    // The particles on screen stay.
  }
}
let fetchedAt = 0;
let secondRead = null;
function fetchConfig() {
  if (Date.now() - fetchedAt < REFETCH_MS) return;
  fetchedAt = Date.now();
  readConfig();
  clearTimeout(secondRead);
  secondRead = setTimeout(readConfig, SECOND_READ_MS);
}

try {
  const cached = localStorage.getItem(STORAGE_KEY);
  if (cached) apply(JSON.parse(cached), false);
} catch {
  // Wait for the file.
}
fetchConfig();

window.addEventListener('storage', (event) => {
  if (event.key !== STORAGE_KEY || !event.newValue) return;
  try {
    apply(JSON.parse(event.newValue), false);
  } catch {
    // Ignore a malformed value.
  }
});
window.addEventListener('focus', () => fetchConfig());
document.addEventListener('visibilitychange', () => { if (!document.hidden) fetchConfig(); });
// The settings hold display values only, so any of this extension's panes may send them.
window.addEventListener('message', (event) => {
  const message = event.data;
  const greets = message?.action === 'hello';
  if (message?.source !== PANE_SOURCE || (!message.config && !greets) || !event.source || !isOwnPane(event.source, EXTENSION_ID)) return;
  if (message.config) apply(message.config, true);
  // A pane that can't see this page (VS Code Web, the desktop app) greets it to learn that the script runs.
  if (greets) /** @type {Window} */ (event.source).postMessage({ source: PAGE_SOURCE }, '*');
});
