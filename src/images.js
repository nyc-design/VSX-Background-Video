// Background images. The extension host downloads each image into a folder next to the player,
// which the editor serves from its own origin. The page then shows them without CORS, without
// credentials, and without a request to another server. A Library file is downloaded with its
// source's credentials, which never reach the page.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { fileTypeFromBuffer } = require('file-type');
const { DEFAULT_ROTATION_SECONDS, IMAGE_AREAS, ROTATION_STOPS } = require('./common.js');
const { writeAtomically } = require('./files.js');

// SVG is left out: the editor serves the file from its own origin, where an SVG opened as a page could run script.
const IMAGE_TYPES = ['png', 'jpg', 'gif', 'webp', 'avif', 'bmp'];
const MAX_IMAGE_BYTES = 50 * 2 ** 20;
const DOWNLOAD_TIMEOUT_MS = 30_000;

// backgroundVideo.images with every area filled in, e.g.
// { editor: { urls: ['https://example.com/a.jpg'], rotate: false, interval: 300 }, sidebar: { urls: [], ... }, ... }
function normalizeGroups(value) {
  return Object.fromEntries(Object.keys(IMAGE_AREAS).map((area) => {
    const group = value?.[area] ?? {};
    const urls = Array.isArray(group.urls) ? group.urls.filter((url) => typeof url === 'string' && url) : [];
    const interval = Number(group.interval);
    return [area, {
      urls: [...new Set(urls)],
      rotate: Boolean(group.rotate),
      interval: interval >= ROTATION_STOPS[0] ? interval : DEFAULT_ROTATION_SECONDS,
    }];
  }));
}

// The groups worth saving: an area with no images and default rotation is left out of settings.json.
function compactGroups(groups) {
  return Object.fromEntries(Object.entries(groups)
    .filter(([, group]) => group.urls.length || group.rotate || group.interval !== DEFAULT_ROTATION_SECONDS));
}

// undefined when url can be added as an image, otherwise why not.
function imageUrlProblem(url) {
  let parsed;
  try {
    parsed = new URL(String(url).trim());
  } catch {
    return 'Enter the full address of an image, starting with https://';
  }
  if (!/^https?:$/.test(parsed.protocol)) return 'Enter the full address of an image, starting with https://';
  if (parsed.username || parsed.password) return 'Leave the user name and password out; add the server to the Library instead, which keeps the password in secret storage';
  return undefined;
}

// Each URL is stored under a name made from its hash, e.g. 3f9c0a1be2d47781.jpg.
const fileStem = (url) => crypto.createHash('sha256').update(url).digest('hex').slice(0, 16);
const STORED_IMAGE = /^([0-9a-f]{16})\.[a-z]+$/;
// The layers of the last sync, which the page reads when it loads, so it shows the current images
// even in a window whose pane hasn't opened.
const LAYERS_FILE = 'layers.json';

// Downloads an image and checks its bytes, not the server's Content-Type, e.g. { bytes, extension: 'jpg' }.
async function downloadImage(url, authorization) {
  const response = await fetch(url, {
    headers: authorization ? { Authorization: authorization } : {},
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`the server answered ${response.status} ${response.statusText}`.trim());
  const tooLarge = new Error(`the image is over ${MAX_IMAGE_BYTES / 2 ** 20} MB`);
  if (Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) throw tooLarge;
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > MAX_IMAGE_BYTES) throw tooLarge;
  const type = await fileTypeFromBuffer(bytes);
  if (!IMAGE_TYPES.includes(type?.ext)) throw new Error(`it isn't a PNG, JPEG, GIF, WebP, AVIF or BMP image${type ? ` (it's ${type.mime})` : ''}`);
  return { bytes, extension: type.ext };
}

class ImageStore {
  // directory() is the folder the page loads images from; authorizationFor(url) gives a Library file's Basic header.
  constructor(directory, authorizationFor) {
    this.directory = directory;
    this.authorizationFor = authorizationFor;
  }

  // Stored images by URL hash, e.g. Map { '3f9c0a1be2d47781' => '3f9c0a1be2d47781.jpg' }.
  storedFiles() {
    const directory = this.directory();
    if (!fs.existsSync(directory)) return new Map();
    return new Map(fs.readdirSync(directory).flatMap((name) => {
      const stem = STORED_IMAGE.exec(name)?.[1];
      return stem ? [[stem, name]] : [];
    }));
  }

  // The stored file's name for url, downloading it first if needed.
  async ensure(url, stored = this.storedFiles()) {
    const stem = fileStem(url);
    if (stored.has(stem)) return stored.get(stem);
    const { bytes, extension } = await downloadImage(url, await this.authorizationFor(url));
    const name = `${stem}.${extension}`;
    fs.mkdirSync(this.directory(), { recursive: true });
    writeAtomically(path.join(this.directory(), name), bytes);
    stored.set(stem, name);
    return name;
  }

  // Downloads what the groups need and removes the images no group uses. Returns the page's layers,
  // e.g. { editor: { files: ['3f9c0a1be2d47781.jpg'], rotate: false, interval: 300 } }, and what failed,
  // e.g. [{ url, message: 'the server answered 404 Not Found' }].
  async sync(groups) {
    const stored = this.storedFiles();
    const used = new Set();
    const layers = {};
    const failures = [];
    for (const [area, group] of Object.entries(groups)) {
      const files = [];
      for (const url of group.urls) {
        try {
          files.push(await this.ensure(url, stored));
        } catch (error) {
          failures.push({ url, message: error.message });
        }
      }
      for (const name of files) used.add(name);
      if (files.length) layers[area] = { files, rotate: group.rotate, interval: group.interval };
    }
    for (const name of stored.values()) {
      if (!used.has(name)) fs.rmSync(path.join(this.directory(), name), { force: true });
    }
    fs.mkdirSync(this.directory(), { recursive: true });
    writeAtomically(path.join(this.directory(), LAYERS_FILE), JSON.stringify(layers));
    return { layers, failures };
  }
}

module.exports = { ImageStore, normalizeGroups, compactGroups, imageUrlProblem, downloadImage };
