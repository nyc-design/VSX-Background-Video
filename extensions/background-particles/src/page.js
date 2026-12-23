// Background Particles in the workbench page. The extension writes this window's settings to
// background-particles-config/<window key>.json next to this script (see extension.js). The page learns of
// a change in three ways, as Background Images' page does:
//  - this window's pane passes it on at once;
//  - a page that hears of one saves it to localStorage, and the browser tells its other windows on the same folder;
//  - the page reads its file again when the tab or window comes back.
// The particles move and draw in a worker (particles-worker.js), so the page only posts the settings, its
// size and the pointer. With the particles off, there is no worker and no listener for those.
// Each floating window gets its own canvas and worker, with the same settings.
import { PAGE_SOURCE, PANE_SOURCE, WORKER_POLICY, normalizeConfig } from './common.js';
import { createSeeThrough } from '../../../shared/page/see-through.js';
import { watchFloatingWindows } from '../../../shared/page/floating-windows.js';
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

// Watched before anything is awaited, so a floating window opened while this script starts isn't missed.
const floatingWindows = watchFloatingWindows();
// The floating windows now open.
const floating = new Set();

const windowKey = (await resolveWindowKey()) ?? 'default';
const CONFIG_URL = new URL(`../background-particles-config/${windowKey}.json`, import.meta.url);
const STORAGE_KEY = `background-particles:config:${windowKey}`;
const seeThrough = createSeeThrough('particles', new URL('../background-particles-colors/', import.meta.url));

// One window's particles: the canvas its worker draws in, which takes no clicks. target is this window or
// one of its floating windows ("Move Editor into New Window"), which allows no scripts of its own.
// Returns { update(config), remove() }.
function createParticleLayer(target, config) {
  let layer = null;
  let worker = null;
  const post = (message) => worker.postMessage(message);
  const targetSize = () => ({ width: target.innerWidth, height: target.innerHeight, pixelRatio: target.devicePixelRatio });
  // The worker learns of the window's size and pointer only while the particles show.
  const onResize = () => post({ type: 'size', size: targetSize() });
  const onPointerMove = (event) => post({ type: 'pointer', x: event.clientX, y: event.clientY });
  // The pointer leaving the page, or moving into an extension's pane (another document), has no related target.
  const onPointerOut = (event) => { if (!event.relatedTarget) post({ type: 'pointer', x: null, y: null }); };
  // Captured, so a part of the workbench that stops a pointer event doesn't hide the pointer from the particles.
  const LISTEN = { capture: true, passive: true };
  /** @type {Array<[EventTarget, string, EventListener]>} */
  const listeners = [[target, 'resize', onResize], [target, 'pointermove', onPointerMove], [target.document, 'pointerout', onPointerOut]];

  // Starts a canvas and a worker of workerWindow, which is target first: a worker's animation frames
  // follow the window that started it, so a floating window's particles keep moving while this window is
  // covered. A floating window that refuses to start a worker (it throws, or the worker reports an error)
  // gets one from this window instead.
  function draw(workerWindow) {
    let started = null;
    try {
      started = startWorker(WORKER_URL, { policyName: WORKER_POLICY, name: 'background-particles', workerWindow });
    } catch (error) {
      if (workerWindow === window) throw error;
      return draw(window);
    }
    // Made by this window's document, because the workbench makes a floating window's createElement throw.
    layer = document.createElement('canvas');
    layer.id = LAYER_ID;
    layer.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;';
    target.document.body.append(layer);
    // The canvas is handed over once: from now on only the worker draws in it.
    const canvas = layer.transferControlToOffscreen();
    worker = started;
    started.onerror = (event) => {
      if (worker !== started) return;
      if (workerWindow === window) return console.error('background-particles worker:', event.message);
      erase();
      draw(window);
      restyle();
    };
    started.postMessage({ type: 'start', canvas, size: targetSize(), config }, [canvas]);
  }
  function erase() {
    worker.terminate();
    layer.remove();
  }
  // See-through and opacity restyle the canvas only.
  function restyle() {
    Object.assign(layer.style, { zIndex: config.seeThrough ? Z_INDEX.particles : Z_INDEX.overParticles, opacity: String(config.opacity) });
  }

  draw(target);
  restyle();
  for (const [source, type, listener] of listeners) source.addEventListener(type, listener, LISTEN);
  return {
    update(next) {
      config = next;
      post({ type: 'config', config });
      restyle();
    },
    remove() {
      for (const [source, type, listener] of listeners) source.removeEventListener(type, listener, LISTEN);
      erase();
    },
  };
}

// The particles of this window and of each floating window, and the settings they show (null while off).
const layers = new Map();
let shown = null;
// The settings shown, as JSON, so an unchanged one does nothing.
let shownConfig = '';

function stop() {
  shown = null;
  for (const layer of layers.values()) layer.remove();
  layers.clear();
}

function start(config) {
  shown = config;
  for (const target of [window, ...floating]) {
    if (layers.has(target)) layers.get(target).update(config);
    else layers.set(target, createParticleLayer(target, config));
  }
}

floatingWindows.onOpen((target) => {
  floating.add(target);
  if (shown) start(shown);
  const removeFilters = seeThrough.addWindow(target);
  return () => {
    removeFilters();
    floating.delete(target);
    layers.get(target)?.remove();
    layers.delete(target);
  };
});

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
