// The images and short videos the page shows, in a folder next to workbench.html
// (background-images-cache), which the editor serves from its own origin. A URL is downloaded by the
// extension host; a saved file is copied from the store. Each file's bytes are checked with file-type,
// so only real images and videos reach the page. Whether the browser can decode a video's codec is
// only known in the page, which tells the pane (see page.js).
// layers.json in the same folder tells the page which files each area shows by default, and
// layers/<window key>.json what one window shows, which differs when its workspace has its own images.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { fileTypeFromBuffer } = require('file-type');
const { MAX_FILE_BYTES } = require('./common.js');
const { copyAtomically, writeAtomically } = require('../../../shared/host/files.js');

// SVG is left out: the editor serves the file from its own origin, where an SVG opened as a page could run script.
const IMAGE_TYPES = ['png', 'jpg', 'gif', 'webp', 'avif', 'bmp'];
// MKV is left out: Safari can't play it in a <video>.
const VIDEO_TYPES = ['mp4', 'm4v', 'mov', 'webm'];
const TYPE_NAMES = 'a PNG, JPEG, GIF, WebP, AVIF or BMP image, or an MP4, MOV or WebM video';
const DOWNLOAD_TIMEOUT_MS = 30_000;
const LAYERS_FILE = 'layers.json';
const WINDOW_LAYERS_FOLDER = 'layers';
// A window's layers file that no window has written for this long is removed, and with it the hold on its images.
const WINDOW_LAYERS_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
// A cached file this new is kept even if no layers name it: another window may have fetched it for
// layers it is about to write.
const NEW_FILE_KEPT_MS = 5 * 60 * 1000;
// A cached file is named after a hash of where it came from, e.g. 3f9c0a1be2d47781.jpg.
const CACHED_FILE = /^([0-9a-f]{16})\.[a-z]+$/;
const hash16 = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);

// undefined when url can be added as an image or video, otherwise why not.
function imageUrlProblem(url) {
  let parsed;
  try {
    parsed = new URL(String(url).trim());
  } catch {
    return 'Enter the full address of an image or video, starting with https://';
  }
  if (!/^https?:$/.test(parsed.protocol)) return 'Enter the full address of an image or video, starting with https://';
  if (parsed.username || parsed.password) return 'Leave the user name and password out of the URL; upload the file instead';
  return undefined;
}

// The file type of bytes, e.g. 'jpg' or 'mp4', checked from the bytes rather than a name or Content-Type.
async function checkMedia(bytes) {
  if (bytes.length > MAX_FILE_BYTES) throw new Error(`the file is over ${MAX_FILE_BYTES / 2 ** 20} MB`);
  const type = await fileTypeFromBuffer(bytes);
  if (![...IMAGE_TYPES, ...VIDEO_TYPES].includes(type?.ext)) throw new Error(`it isn't ${TYPE_NAMES}${type ? ` (it's ${type.mime})` : ''}`);
  return type.ext;
}

// Downloads and checks an image or video, e.g. { bytes, extension: 'jpg' }.
async function downloadMedia(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`the server answered ${response.status} ${response.statusText}`.trim());
  if (Number(response.headers.get('content-length')) > MAX_FILE_BYTES) throw new Error(`the file is over ${MAX_FILE_BYTES / 2 ** 20} MB`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { bytes, extension: await checkMedia(bytes) };
}

class ImageCache {
  // directory() is the folder the page loads images from; store is the shared Store (saved files).
  constructor(directory, store) {
    this.directory = directory;
    this.store = store;
  }

  // Cached files by stem, e.g. Map { '3f9c0a1be2d47781' => '3f9c0a1be2d47781.jpg' }.
  cachedFiles() {
    const directory = this.directory();
    if (!fs.existsSync(directory)) return new Map();
    return new Map(fs.readdirSync(directory).flatMap((name) => {
      const stem = CACHED_FILE.exec(name)?.[1];
      return stem ? [[stem, name]] : [];
    }));
  }

  // The cached file's name for an area's image, downloading or copying it first if needed.
  // A saved file's stem changes with its size and time, so a replaced file is copied again.
  async ensure(image, cached = this.cachedFiles()) {
    if (image.saved) {
      const source = this.store.savedPath(image.saved);
      const stats = fs.statSync(source, { throwIfNoEntry: false });
      if (!stats) throw new Error(`the saved image ${image.saved} is gone`);
      const stem = hash16(`saved:${image.saved}:${stats.size}:${stats.mtimeMs}`);
      if (cached.has(stem)) return cached.get(stem);
      const name = `${stem}${path.extname(image.saved).toLowerCase()}`;
      copyAtomically(source, path.join(this.directory(), name));
      cached.set(stem, name);
      return name;
    }
    const stem = hash16(image.url);
    if (cached.has(stem)) return cached.get(stem);
    const { bytes, extension } = await downloadMedia(image.url);
    const name = `${stem}.${extension}`;
    fs.mkdirSync(this.directory(), { recursive: true });
    writeAtomically(path.join(this.directory(), name), bytes);
    cached.set(stem, name);
    return name;
  }

  // The page's layers for a state, e.g.
  // { seeThrough: true, areas: { editor: { files: ['3f9c0a1be2d47781.jpg'], current: '3f9c0a1be2d47781.jpg', opacity: 0.4, fit: 'cover', rotate: false, interval: 300 } } },
  // where current is the file of the area's current image, or its first file if that one failed. Also
  // what failed, e.g. [{ image: { url }, message: 'the server answered 404 Not Found' }], and which
  // image each file came from, e.g. { '3f9c0a1be2d47781.jpg': { url } }, so the pane can name a file
  // the page couldn't play. Fetches what the areas need into cached, and adds their files to used.
  // While images are turned off the page gets no areas, and nothing is fetched.
  async layersOf(state, cached, used) {
    const areas = {};
    const failures = [];
    const sources = {};
    for (const [area, group] of Object.entries(state.enabled ? state.areas : {})) {
      const files = [];
      let current;
      for (const [index, image] of group.images.entries()) {
        try {
          const name = await this.ensure(image, cached);
          files.push(name);
          sources[name] = image;
          if (index === group.current) current = name;
        } catch (error) {
          failures.push({ image, message: error.message });
        }
      }
      for (const name of files) used.add(name);
      if (files.length) areas[area] = { files, current: current ?? files[0], opacity: group.opacity, fit: group.fit, rotate: group.rotate, interval: group.interval };
    }
    return { layers: { seeThrough: state.seeThrough, areas }, failures, sources };
  }

  // The files other windows' layers name, so this window's sync leaves them in the cache. A layers file
  // that no window has written for WINDOW_LAYERS_KEPT_MS is removed instead.
  otherWindowsFiles(ownFile) {
    const folder = path.join(this.directory(), WINDOW_LAYERS_FOLDER);
    const files = new Set();
    if (!fs.existsSync(folder)) return files;
    for (const name of fs.readdirSync(folder)) {
      const file = path.join(folder, name);
      if (file === ownFile || !name.endsWith('.json')) continue;
      try {
        if (Date.now() - fs.statSync(file).mtimeMs > WINDOW_LAYERS_KEPT_MS) {
          fs.rmSync(file, { force: true });
          continue;
        }
        for (const area of Object.values(JSON.parse(fs.readFileSync(file, 'utf8')).areas ?? {})) for (const cachedFile of area.files ?? []) files.add(cachedFile);
      } catch {
        // Another window is writing or removing the file.
      }
    }
    return files;
  }

  // Makes the cache match what the windows show. state is what this window shows and defaults what a
  // window with no images of its own shows (the same object when this window has none); windowKey names
  // this window's layers file, and is null for a window with no folder. Writes layers.json from
  // defaults and this window's file from state, fetches what both need and removes the cached files
  // that no window's layers name. Returns the window's { layers, failures, sources } (see layersOf).
  async sync(state, defaults = state, windowKey = null) {
    const cached = this.cachedFiles();
    const used = new Set();
    const shown = await this.layersOf(state, cached, used);
    const defaultLayers = defaults === state ? shown.layers : (await this.layersOf(defaults, cached, used)).layers;
    fs.mkdirSync(this.directory(), { recursive: true });
    writeAtomically(path.join(this.directory(), LAYERS_FILE), JSON.stringify(defaultLayers));
    const windowFile = windowKey ? path.join(this.directory(), WINDOW_LAYERS_FOLDER, `${windowKey}.json`) : null;
    if (windowFile) {
      fs.mkdirSync(path.dirname(windowFile), { recursive: true });
      writeAtomically(windowFile, JSON.stringify(shown.layers));
    }
    // While images are turned off nothing is removed, so turning them on again fetches nothing.
    if (state.enabled) {
      const others = this.otherWindowsFiles(windowFile);
      for (const name of cached.values()) {
        if (used.has(name) || others.has(name)) continue;
        const file = path.join(this.directory(), name);
        const age = Date.now() - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0);
        if (age > NEW_FILE_KEPT_MS) fs.rmSync(file, { force: true });
      }
    }
    return shown;
  }
}

module.exports = { ImageCache, imageUrlProblem, checkMedia, downloadMedia };
