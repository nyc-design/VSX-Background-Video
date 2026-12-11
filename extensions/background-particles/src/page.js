// Background Particles in the workbench page. The extension writes this window's settings to
// background-particles-config/<window key>.json next to this script (see extension.js). The page learns of
// a change in three ways, as Background Images' page does:
//  - this window's pane passes it on at once;
//  - a page that hears of one saves it to localStorage, and the browser tells its other windows on the same folder;
//  - the page reads its file again when the tab or window comes back.
// The particles move and draw in a worker (particles-worker.js), so the page only posts the settings, its
// size, the pointer and whether it shows. With the particles off, there is no worker and no listener for those.
import { PAGE_SOURCE, PANE_SOURCE, WORKER_POLICY, normalizeConfig } from './common.js';
import { createSeeThrough } from '../../../shared/page/see-through.js';
import { startWorker } from '../../../shared/page/start-worker.js';
import { Z_INDEX } from '../../../shared/page/z-index.js';
import { isOwnPane } from '../../../shared/frames.js';
import { resolveWindowKey } from '../../../shared/page/window-key.js';

// The workbench gives each webview host iframe a URL with ?extensionId=<this id> (set by build.mjs).
const EXTENSION_ID = __EXTENSION_ID__;
// The settings file is read again at most this often, however often focus comes back.
const REFETCH_MS = 2000;
// The extension host may write the file a moment after the page read it, so the page reads it once more this long after.
const SECOND_READ_MS = 1500;
const LAYER_ID = 'background-particles';
const WORKER_URL = new URL('./particles-worker.js', import.meta.url);
// See-through UI clears the whole window, because the particles cover all of it.
const FULL_WINDOW = new Set(['fullscreen']);

const windowKey = (await resolveWindowKey()) ?? 'default';
const CONFIG_URL = new URL(`../background-particles-config/${windowKey}.json`, import.meta.url);
const STORAGE_KEY = `background-particles:config:${windowKey}`;
const seeThrough = createSeeThrough('particles', new URL('../background-particles-colors/', import.meta.url));

// The canvas the worker draws in, which takes no clicks, and the worker.
let layer = null;
let worker = null;
// The settings shown, as JSON, so an unchanged one does nothing.
let shownConfig = '';

const post = (message) => worker.postMessage(message);
const pageSize = () => ({ width: window.innerWidth, height: window.innerHeight, pixelRatio: window.devicePixelRatio });
// The worker learns of the page's size, pointer and visibility only while the particles show.
const onResize = () => post({ type: 'size', size: pageSize() });
const onPointerMove = (event) => post({ type: 'pointer', x: event.clientX, y: event.clientY });
// The pointer leaving the page, or moving into an extension's pane (another document), has no related target.
const onPointerOut = (event) => { if (!event.relatedTarget) post({ type: 'pointer', x: null, y: null }); };
const onVisibility = () => post({ type: 'visible', visible: !document.hidden });
// Captured, so a part of the workbench that stops a pointer event doesn't hide the pointer from the particles.
const LISTEN = { capture: true, passive: true };
/** @type {Array<[EventTarget, string, EventListener]>} */
const listeners = [[window, 'resize', onResize], [window, 'pointermove', onPointerMove], [document, 'pointerout', onPointerOut], [document, 'visibilitychange', onVisibility]];

function stop() {
  for (const [target, type, listener] of listeners) target.removeEventListener(type, listener, LISTEN);
  worker?.terminate();
  worker = null;
  layer?.remove();
  layer = null;
}

function start(config) {
  if (!layer) {
    layer = document.createElement('canvas');
    layer.id = LAYER_ID;
    layer.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;';
    document.body.append(layer);
    // The canvas is handed over once: from now on only the worker draws in it.
    const canvas = layer.transferControlToOffscreen();
    worker = startWorker(WORKER_URL, { policyName: WORKER_POLICY, name: 'background-particles' });
    worker.onerror = (event) => console.error('background-particles worker:', event.message);
    worker.postMessage({ type: 'start', canvas, size: pageSize(), config }, [canvas]);
    for (const [target, type, listener] of listeners) target.addEventListener(type, listener, LISTEN);
    if (document.hidden) onVisibility();
  } else {
    post({ type: 'config', config });
  }
  // See-through and opacity restyle the canvas only.
  Object.assign(layer.style, { zIndex: config.seeThrough ? Z_INDEX.particles : Z_INDEX.overParticles, opacity: String(config.opacity) });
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
