// The images the page shows, in a folder next to workbench.html (background-images-cache), which the
// editor serves from its own origin. A URL is downloaded by the extension host; a saved file is copied
// from the store. Each file's bytes are checked with file-type, so only real images reach the page.
// layers.json in the same folder tells the page which files each area shows.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { fileTypeFromBuffer } = require('file-type');
const { MAX_IMAGE_BYTES } = require('./common.js');
const { copyAtomically, writeAtomically } = require('../../../shared/host/files.js');

// SVG is left out: the editor serves the file from its own origin, where an SVG opened as a page could run script.
const IMAGE_TYPES = ['png', 'jpg', 'gif', 'webp', 'avif', 'bmp'];
const DOWNLOAD_TIMEOUT_MS = 30_000;
const LAYERS_FILE = 'layers.json';
// A cached file is named after a hash of where it came from, e.g. 3f9c0a1be2d47781.jpg.
const CACHED_FILE = /^([0-9a-f]{16})\.[a-z]+$/;
const hash16 = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);

// undefined when url can be added as an image, otherwise why not.
function imageUrlProblem(url) {
  let parsed;
  try {
    parsed = new URL(String(url).trim());
  } catch {
    return 'Enter the full address of an image, starting with https://';
  }
  if (!/^https?:$/.test(parsed.protocol)) return 'Enter the full address of an image, starting with https://';
  if (parsed.username || parsed.password) return 'Leave the user name and password out of the URL; upload the image instead';
  return undefined;
}

// The image type of bytes, e.g. 'jpg', checked from the bytes rather than a name or Content-Type.
async function checkImage(bytes) {
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`the image is over ${MAX_IMAGE_BYTES / 2 ** 20} MB`);
  const type = await fileTypeFromBuffer(bytes);
  if (!IMAGE_TYPES.includes(type?.ext)) throw new Error(`it isn't a PNG, JPEG, GIF, WebP, AVIF or BMP image${type ? ` (it's ${type.mime})` : ''}`);
  return type.ext;
}

// Downloads and checks an image, e.g. { bytes, extension: 'jpg' }.
async function downloadImage(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`the server answered ${response.status} ${response.statusText}`.trim());
  if (Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) throw new Error(`the image is over ${MAX_IMAGE_BYTES / 2 ** 20} MB`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { bytes, extension: await checkImage(bytes) };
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
    const { bytes, extension } = await downloadImage(image.url);
    const name = `${stem}.${extension}`;
    fs.mkdirSync(this.directory(), { recursive: true });
    writeAtomically(path.join(this.directory(), name), bytes);
    cached.set(stem, name);
    return name;
  }

  // Makes the cache match the state: fetches what the areas need, removes the rest and writes
  // layers.json. Returns the page's layers, e.g.
  // { opacity: 0.4, areas: { editor: { files: ['3f9c0a1be2d47781.jpg'], fit: 'cover', rotate: false, interval: 300 } } },
  // and what failed, e.g. [{ image: { url }, message: 'the server answered 404 Not Found' }].
  // While images are turned off the page gets no areas, and nothing is fetched or removed.
  async sync(state) {
    const areas = {};
    const failures = [];
    if (state.enabled) {
      const cached = this.cachedFiles();
      const used = new Set();
      for (const [area, group] of Object.entries(state.areas)) {
        const files = [];
        for (const image of group.images) {
          try {
            files.push(await this.ensure(image, cached));
          } catch (error) {
            failures.push({ image, message: error.message });
          }
        }
        for (const name of files) used.add(name);
        if (files.length) areas[area] = { files, fit: group.fit, rotate: group.rotate, interval: group.interval };
      }
      for (const name of cached.values()) {
        if (!used.has(name)) fs.rmSync(path.join(this.directory(), name), { force: true });
      }
    }
    const layers = { opacity: state.opacity, areas };
    fs.mkdirSync(this.directory(), { recursive: true });
    writeAtomically(path.join(this.directory(), LAYERS_FILE), JSON.stringify(layers));
    return { layers, failures };
  }
}

module.exports = { ImageCache, imageUrlProblem, checkImage, downloadImage };
