// One layer per area that has images, behind the UI on a black backing, so it hides the layers
// under it and its opacity works as brightness (see shared/page/stage.js for the order).
// The extension puts the files in background-images-cache (see cache.js), so they load from the
// editor's own origin. Nothing here runs while no area rotates. A rotating area has one timer,
// which stops while the tab is hidden.
import { AREAS } from './common.js';
import { Z_INDEX, markLayer } from '../../../shared/page/stage.js';
import { areaRect, createAreaWatcher } from '../../../shared/page/areas.js';

const IMAGE_BASE = new URL('../background-images-cache/', import.meta.url);
// The layers the extension last wrote.
export const LAYERS_URL = new URL('layers.json', IMAGE_BASE);

export function createImageLayers() {
  // Holds the layers without boxing them: display:contents makes no box and no stacking context,
  // so each layer's z-index places it among the page's own layers.
  // Ctrl+Alt+H hides the container, and with it every layer (see stage.js).
  const container = markLayer(document.createElement('div'));
  container.style.display = 'contents';
  document.body.append(container);
  // Each area with images, e.g. 'editor' → { element, image, files, index, rotate, interval, timer, removed }.
  const layers = new Map();
  let visibilityListener = null;

  function layout() {
    for (const [area, layer] of layers) {
      const rect = areaRect(area);
      layer.element.style.display = rect ? 'block' : 'none';
      if (rect) Object.assign(layer.element.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    }
  }
  const watchAreas = createAreaWatcher(layout);

  // Shows the layer's current file once it has decoded, so rotating never flashes an empty frame.
  async function show(layer) {
    const url = new URL(layer.files[layer.index], IMAGE_BASE).href;
    const preload = new Image();
    preload.src = url;
    // A file removed by another window's sync fails here, and the layer keeps its picture.
    await preload.decode().catch(() => {});
    if (!layer.removed) layer.image.src = url;
  }

  function schedule(layer) {
    clearTimeout(layer.timer);
    layer.timer = null;
    if (layer.removed || !layer.rotate || layer.files.length < 2 || document.hidden) return;
    layer.timer = setTimeout(async () => {
      layer.index = (layer.index + 1) % layer.files.length;
      await show(layer);
      schedule(layer);
    }, layer.interval * 1000);
  }

  // The visibilitychange listener exists only while some area rotates.
  function watchVisibility() {
    const rotating = [...layers.values()].some((layer) => layer.rotate && layer.files.length > 1);
    if (rotating && !visibilityListener) {
      visibilityListener = new AbortController();
      document.addEventListener('visibilitychange', () => { for (const layer of layers.values()) schedule(layer); }, { signal: visibilityListener.signal });
    } else if (!rotating && visibilityListener) {
      visibilityListener.abort();
      visibilityListener = null;
    }
  }

  function createLayer(area) {
    const element = document.createElement('div');
    element.style.cssText = `position:fixed;pointer-events:none;overflow:hidden;display:none;background:#000;z-index:${area === 'fullscreen' ? Z_INDEX.fullscreenImage : Z_INDEX.partImage};`;
    const image = document.createElement('img');
    image.alt = '';
    image.style.cssText = 'display:block;width:100%;height:100%;';
    element.append(image);
    container.append(element);
    return { element, image, files: [], index: 0, rotate: false, interval: 0, timer: null, removed: false };
  }

  // Applies the extension's layers, e.g.
  // { opacity: 0.4, areas: { editor: { files: ['3f9c0a1be2d47781.jpg'], fit: 'cover', rotate: false, interval: 300 } } }.
  // Returns the areas that have images.
  function update(config) {
    for (const area of Object.keys(AREAS)) {
      const wanted = config?.areas?.[area];
      let layer = layers.get(area);
      if (!wanted?.files?.length) {
        if (!layer) continue;
        layer.removed = true;
        clearTimeout(layer.timer);
        layer.element.remove();
        layers.delete(area);
        continue;
      }
      if (!layer) {
        layer = createLayer(area);
        layers.set(area, layer);
      }
      const filesChanged = JSON.stringify(wanted.files) !== JSON.stringify(layer.files);
      const timingChanged = Boolean(wanted.rotate) !== layer.rotate || Number(wanted.interval) !== layer.interval;
      if (filesChanged) {
        // The picture on screen stays if it is still in the list.
        const current = layer.files[layer.index];
        layer.files = [...wanted.files];
        layer.index = Math.max(0, layer.files.indexOf(current));
        show(layer);
      }
      layer.rotate = Boolean(wanted.rotate);
      layer.interval = Number(wanted.interval);
      if (filesChanged || timingChanged) schedule(layer);
      Object.assign(layer.image.style, { opacity: String(config.opacity), objectFit: wanted.fit === 'contain' ? 'contain' : 'cover' });
    }
    watchAreas(new Set(layers.keys()));
    layout();
    watchVisibility();
    return new Set(layers.keys());
  }

  return { update };
}
