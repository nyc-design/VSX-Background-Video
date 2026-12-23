// One layer per area that has images. With See-through UI on, a layer sits behind the UI and its
// opacity works as brightness: a picture is darkened with filter: brightness(), which keeps its
// transparent pixels, so a PNG's clear parts show the layer under it (see shared/page/z-index.js for the
// order). A video has no transparent pixels, so it is faded over a black backing, which looks the same
// and costs nothing per frame. With See-through off, the layer is drawn over the UI at its opacity.
// The extension puts the files in background-images-cache (see cache.js), so they load from the
// editor's own origin.
//
// A video file plays muted and looping in a <video> that is never added to the page, and each new frame
// is drawn into the layer's canvas. In Safari's native fullscreen a playing <video> on the page makes
// macOS pace the whole window to the film, so scrolling stutters; a canvas doesn't (see Background
// Video's README). Videos pause while the tab is hidden.
//
// Nothing here runs while no area rotates or plays a video. A rotating area has one timer, which stops
// while the tab is hidden; a playing video draws once per video frame.
import { AREAS, isVideoFile } from './common.js';
import { Z_INDEX } from '../../../shared/page/z-index.js';
import { areaRect, createAreaWatcher } from '../../../shared/page/areas.js';

// The folder the extension puts the image files and the layers files in.
export const IMAGE_BASE = new URL('../background-images-cache/', import.meta.url);

// onUnplayable(file) is called with a video file this browser can't play, and onShown(area, file)
// with each file an area starts showing, e.g. when it rotates, so the pane can highlight it.
// target is the window the layers go in: this one, or one of its floating windows. Elements are always
// made by this window's document and then placed in target's, because the workbench makes a floating
// window's createElement throw.
export function createImageLayers({ onUnplayable, onShown, target = window }) {
  const page = target.document;
  // Holds the layers without boxing them: display:contents makes no box and no stacking context,
  // so each layer's z-index places it among the page's own layers.
  const container = document.createElement('div');
  container.style.display = 'contents';
  page.body.append(container);
  // Each area with images, e.g. 'editor' → { element, image, canvas, video, files, current, index, rotate, interval, timer, removed }.
  const layers = new Map();
  let pageListeners = null;

  function layout() {
    for (const [area, layer] of layers) {
      const rect = areaRect(area, target);
      layer.element.style.display = rect ? 'block' : 'none';
      if (rect) Object.assign(layer.element.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    }
  }
  const watchAreas = createAreaWatcher(layout, target);

  const shouldPlay = () => !page.hidden;
  function playOrPause(layer) {
    if (!layer.video) return;
    if (shouldPlay()) layer.video.play().catch(() => {});
    else layer.video.pause();
  }

  function stopVideo(layer) {
    if (!layer.video) return;
    layer.video.pause();
    layer.video.removeAttribute('src');
    layer.video.load();
    layer.video = null;
  }

  // Draws each new frame of the layer's video into its canvas until the video changes.
  function drawFrames(layer, video) {
    const context = layer.canvas.getContext('2d');
    const draw = () => {
      if (layer.video !== video) return;
      context.drawImage(video, 0, 0, layer.canvas.width, layer.canvas.height);
      video.requestVideoFrameCallback(draw);
    };
    video.requestVideoFrameCallback(draw);
  }

  // Safari plays a video only from a server that answers range requests. code-server serves the page
  // from /stable-<commit>/static/out/, which doesn't, and the same files from /_static/lib/vscode/out/,
  // which does (express.static). Other editors keep the first URL, which Chromium plays.
  const rangedUrl = (url) => url.replace(/\/stable-[^/]+\/static\/out\//, '/_static/lib/vscode/out/');

  // Loads a video and resolves once its first frame has decoded, or with null if it can't play.
  function loadVideo(url) {
    const video = document.createElement('video');
    Object.assign(video, { muted: true, loop: true, playsInline: true, preload: 'auto' });
    return new Promise((resolve) => {
      video.addEventListener('loadeddata', () => resolve(video), { once: true });
      video.addEventListener('error', () => resolve(null), { once: true });
      video.src = rangedUrl(url);
    });
  }

  // Applies the layer's look, e.g. { seeThrough: true, behindZ: '-2', opacity: '0.4', fit: 'cover' }, to
  // what it shows now: the black backing only goes under a video (see the top of this file).
  function applyLook(layer) {
    const { seeThrough, behindZ, opacity, fit } = layer.look ?? {};
    if (!behindZ) return;
    Object.assign(layer.element.style, { zIndex: seeThrough ? behindZ : Z_INDEX.overImage, background: seeThrough && layer.video ? '#000' : 'transparent' });
    const darken = seeThrough && opacity !== '1';
    Object.assign(layer.image.style, { objectFit: fit, opacity: seeThrough ? '1' : opacity, filter: darken ? `brightness(${opacity})` : '' });
    Object.assign(layer.canvas.style, { objectFit: fit, opacity });
  }

  // Shows the layer's current file once it has decoded, so rotating never flashes an empty frame.
  async function show(layer) {
    const file = layer.files[layer.index];
    const url = new URL(file, IMAGE_BASE).href;
    if (isVideoFile(file)) {
      const video = await loadVideo(url);
      if (!video) {
        onUnplayable(file);
        return;
      }
      if (layer.removed || layer.files[layer.index] !== file) return;
      stopVideo(layer);
      layer.video = video;
      layer.canvas.width = video.videoWidth;
      layer.canvas.height = video.videoHeight;
      drawFrames(layer, video);
      playOrPause(layer);
      layer.image.style.display = 'none';
      layer.canvas.style.display = 'block';
    } else {
      const preload = new Image();
      preload.src = url;
      // A file removed by another window's sync fails here, and the layer keeps its picture.
      await preload.decode().catch(() => {});
      if (layer.removed || layer.files[layer.index] !== file) return;
      stopVideo(layer);
      layer.image.src = url;
      layer.image.style.display = 'block';
      layer.canvas.style.display = 'none';
      layer.canvas.width = layer.canvas.height = 0;
    }
    applyLook(layer);
    onShown(layer.area, file);
    watchPage();
  }

  function schedule(layer) {
    clearTimeout(layer.timer);
    layer.timer = null;
    if (layer.removed || !layer.rotate || layer.files.length < 2 || page.hidden) return;
    layer.timer = setTimeout(async () => {
      layer.index = (layer.index + 1) % layer.files.length;
      await show(layer);
      schedule(layer);
    }, layer.interval * 1000);
  }

  // The tab's visibility matters only while some area rotates or plays a video.
  function watchPage() {
    const active = [...layers.values()].some((layer) => layer.video || (layer.rotate && layer.files.length > 1));
    if (active && !pageListeners) {
      pageListeners = new AbortController();
      const update = () => {
        for (const layer of layers.values()) {
          schedule(layer);
          playOrPause(layer);
        }
      };
      page.addEventListener('visibilitychange', update, { signal: pageListeners.signal });
    } else if (!active && pageListeners) {
      pageListeners.abort();
      pageListeners = null;
    }
  }

  function createLayer(area) {
    const element = document.createElement('div');
    element.style.cssText = 'position:fixed;pointer-events:none;overflow:hidden;display:none;';
    const image = document.createElement('img');
    image.alt = '';
    const canvas = document.createElement('canvas');
    for (const media of [image, canvas]) media.style.cssText = 'display:none;width:100%;height:100%;';
    element.append(image, canvas);
    container.append(element);
    return { area, element, image, canvas, video: null, files: [], current: '', index: 0, rotate: false, interval: 0, timer: null, removed: false };
  }

  function removeLayer(area, layer) {
    layer.removed = true;
    clearTimeout(layer.timer);
    stopVideo(layer);
    layer.element.remove();
    layers.delete(area);
  }

  // Applies the extension's layers, e.g. { seeThrough: true, areas: { editor: { files: ['3f9c0a1be2d47781.jpg'],
  // current: '3f9c0a1be2d47781.jpg', opacity: 0.4, fit: 'cover', rotate: false, interval: 300 } } }.
  // Returns the areas that have images.
  function update(config) {
    const seeThrough = config?.seeThrough !== false;
    for (const area of Object.keys(AREAS)) {
      const wanted = config?.areas?.[area];
      let layer = layers.get(area);
      if (!wanted?.files?.length) {
        if (layer) removeLayer(area, layer);
        continue;
      }
      if (!layer) {
        layer = createLayer(area);
        layers.set(area, layer);
      }
      const filesChanged = JSON.stringify(wanted.files) !== JSON.stringify(layer.files);
      // A new current file (picked in the pane) is shown at once; otherwise the picture on screen
      // stays if it is still in the list, so a rotating area doesn't jump back.
      const currentChanged = (wanted.current ?? '') !== layer.current;
      const timingChanged = Boolean(wanted.rotate) !== layer.rotate || Number(wanted.interval) !== layer.interval;
      if (filesChanged || currentChanged) {
        const onScreen = layer.files[layer.index];
        layer.files = [...wanted.files];
        layer.current = wanted.current ?? '';
        layer.index = Math.max(0, layer.files.indexOf(currentChanged ? layer.current : onScreen));
        if (layer.files[layer.index] !== onScreen) show(layer);
      }
      layer.rotate = Boolean(wanted.rotate);
      layer.interval = Number(wanted.interval);
      if (filesChanged || currentChanged || timingChanged) schedule(layer);
      const behindZ = area === 'fullscreen' ? Z_INDEX.fullscreenImage : Z_INDEX.partImage;
      layer.look = { seeThrough, behindZ, opacity: String(wanted.opacity ?? 0.4), fit: wanted.fit === 'contain' ? 'contain' : 'cover' };
      applyLook(layer);
    }
    watchAreas(new Set(layers.keys()));
    layout();
    watchPage();
    return new Set(layers.keys());
  }

  // Takes every layer out, as when target (a floating window) closes.
  function remove() {
    update(null);
    container.remove();
  }

  return { update, remove };
}
