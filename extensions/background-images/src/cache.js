// The images and short videos the page shows, in a folder next to workbench.html
// (background-images-cache), which the editor serves from its own origin. A URL is downloaded by the
// extension host; a saved file is copied from the store. Each file's bytes are checked with file-type,
// so only real images and videos reach the page. Whether the browser can decode a video's codec is
// only known in the page, which tells the pane (see page.js).
// layers.json in the same folder tells the page which files each area shows.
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

  // Makes the cache match the state: fetches what the areas need, removes the rest and writes
  // layers.json. Returns the page's layers, e.g.
  // { seeThrough: true, areas: { editor: { files: ['3f9c0a1be2d47781.jpg'], current: '3f9c0a1be2d47781.jpg', opacity: 0.4, fit: 'cover', rotate: false, interval: 300 } } },
  // where current is the file of the area's current image, or its first file if that one failed,
  // what failed, e.g. [{ image: { url }, message: 'the server answered 404 Not Found' }], and which
  // image each file came from, e.g. { '3f9c0a1be2d47781.jpg': { url } }, so the pane can name a file
  // the page couldn't play.
  // While images are turned off the page gets no areas, and nothing is fetched or removed.
  async sync(state) {
    const areas = {};
    const failures = [];
    const sources = {};
    if (state.enabled) {
      const cached = this.cachedFiles();
      const used = new Set();
      for (const [area, group] of Object.entries(state.areas)) {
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
      for (const name of cached.values()) {
        if (!used.has(name)) fs.rmSync(path.join(this.directory(), name), { force: true });
      }
    }
    const layers = { seeThrough: state.seeThrough, areas };
    fs.mkdirSync(this.directory(), { recursive: true });
    writeAtomically(path.join(this.directory(), LAYERS_FILE), JSON.stringify(layers));
    return { layers, failures, sources };
  }
}

module.exports = { ImageCache, imageUrlProblem, checkMedia, downloadMedia };
