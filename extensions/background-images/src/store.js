// What every window and workspace shares: state.json (Show images, See-through UI, and each area's
// images, opacity, fit and rotation) and the saved/ folder of image files that must outlive their URL (uploads, and URLs
// the user chose to save). Both live in the extension's global storage, which every workspace on the
// host mounts (Coder-Workspaces bind-mounts code-server's User/globalStorage), so they survive restarts.
const fs = require('node:fs');
const path = require('node:path');
const { AREAS, DEFAULT_OPACITY, DEFAULT_ROTATION_SECONDS, FITS, ROTATION_STOPS } = require('./common.js');
const { writeAtomically } = require('../../../shared/host/files.js');

const STATE_FILE = 'state.json';
const SAVED_FOLDER = 'saved';

// An area's image (or short video) is a URL ({ url }), a saved file ({ saved: 'sunset.jpg' }) or a
// saved copy of a URL ({ url, saved }). A saved file is shown from its copy, so it works after the URL goes away.
function normalizeImage(image) {
  const url = typeof image?.url === 'string' && image.url ? image.url : undefined;
  const saved = typeof image?.saved === 'string' && image.saved ? path.basename(image.saved) : undefined;
  return url || saved ? { ...(url ? { url } : {}), ...(saved ? { saved } : {}) } : null;
}

// A number from 0 to 1, or undefined.
const asOpacity = (value) => (value !== null && value !== '' && Number(value) >= 0 && Number(value) <= 1 ? Number(value) : undefined);

// state.json with every field filled in, e.g.
// { enabled: true, seeThrough: true, areas: { editor: { images: [{ url }], current: 0, opacity: 0.4, fit: 'cover', rotate: false, interval: 300 }, ... } }
// current is the image the area shows, and the one rotation starts from.
// Before opacity was per area, one opacity applied to every area, so it is each area's starting value.
function normalizeState(value) {
  const sharedOpacity = asOpacity(value?.opacity) ?? DEFAULT_OPACITY;
  return {
    enabled: value?.enabled !== false,
    seeThrough: value?.seeThrough !== false,
    areas: Object.fromEntries(Object.keys(AREAS).map((area) => {
      const group = value?.areas?.[area] ?? {};
      const interval = Number(group.interval);
      const images = (Array.isArray(group.images) ? group.images : []).map(normalizeImage).filter(Boolean);
      const current = Math.trunc(Number(group.current));
      return [area, {
        images,
        current: current > 0 && current < images.length ? current : 0,
        opacity: asOpacity(group.opacity) ?? sharedOpacity,
        fit: Object.hasOwn(FITS, group.fit) ? group.fit : 'cover',
        rotate: Boolean(group.rotate),
        interval: interval >= ROTATION_STOPS[0] ? interval : DEFAULT_ROTATION_SECONDS,
      }];
    })),
  };
}

// A saved file's name from the name it came with, e.g. 'My Photo.JPG' → 'My Photo.jpg', kept clear of
// existing names with a number, e.g. 'My Photo (2).jpg'. extension is the type its bytes were checked as.
function savedName(wanted, extension, taken) {
  const stem = path.basename(String(wanted || 'image')).replace(/\.[^.]*$/, '').replace(/[^\w .()-]+/g, '_').trim().slice(0, 80) || 'image';
  let name = `${stem}.${extension}`;
  for (let number = 2; taken.has(name); number += 1) name = `${stem} (${number}).${extension}`;
  return name;
}

class Store {
  // directory is the extension's global storage folder.
  constructor(directory) {
    this.directory = directory;
    this.savedDirectory = path.join(directory, SAVED_FOLDER);
    this.stateFile = path.join(directory, STATE_FILE);
    this.updates = Promise.resolve();
  }

  read() {
    try {
      return normalizeState(JSON.parse(fs.readFileSync(this.stateFile, 'utf8')));
    } catch {
      return normalizeState({});
    }
  }

  // Changes the state with change(state) and saves it. Updates run one at a time and each reads the
  // file first, so two quick changes (Rotate, then the interval) don't both start from the same state.
  update(change) {
    const update = this.updates.then(() => {
      const state = this.read();
      change(state);
      fs.mkdirSync(this.directory, { recursive: true });
      writeAtomically(this.stateFile, `${JSON.stringify(normalizeState(state), null, 2)}\n`);
      return state;
    });
    this.updates = update.catch(() => {});
    return update;
  }

  // Saves the store's first state.json from the backgroundVideo.images setting of Background Video
  // 0.7.0 previews, e.g. { sidebar: { urls: [...], rotate: true, interval: 10 } }.
  importFrom(groups) {
    if (fs.existsSync(this.stateFile) || !groups || typeof groups !== 'object') return false;
    return this.update((state) => {
      for (const [area, group] of Object.entries(groups)) {
        if (!state.areas[area]) continue;
        state.areas[area] = { ...state.areas[area], images: (group?.urls ?? []).map((url) => ({ url })), rotate: group?.rotate, interval: group?.interval };
      }
    }).then(() => true);
  }

  // The saved files, e.g. [{ name: 'sunset.jpg', size: 81234, modified: 1796677889000 }], by name.
  savedFiles() {
    if (!fs.existsSync(this.savedDirectory)) return [];
    return fs.readdirSync(this.savedDirectory)
      .filter((name) => !name.startsWith('.') && !name.endsWith('.tmp'))
      .flatMap((name) => {
        const stats = fs.statSync(path.join(this.savedDirectory, name), { throwIfNoEntry: false });
        return stats?.isFile() ? [{ name, size: stats.size, modified: stats.mtimeMs }] : [];
      })
      .sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }));
  }

  savedPath(name) {
    return path.join(this.savedDirectory, path.basename(name));
  }

  // Saves checked image bytes under a free name and returns that name.
  saveFile(bytes, wantedName, extension) {
    fs.mkdirSync(this.savedDirectory, { recursive: true });
    const name = savedName(wantedName, extension, new Set(this.savedFiles().map((file) => file.name)));
    writeAtomically(this.savedPath(name), bytes);
    return name;
  }

  // Renames a saved file, keeping its extension, and points every area at the new name.
  async renameSaved(name, wantedName) {
    const extension = path.extname(name).slice(1);
    const taken = new Set(this.savedFiles().map((file) => file.name).filter((existing) => existing !== name));
    const renamed = savedName(wantedName, extension, taken);
    if (renamed === name) return name;
    fs.renameSync(this.savedPath(name), this.savedPath(renamed));
    await this.update((state) => {
      for (const group of Object.values(state.areas)) {
        for (const image of group.images) if (image.saved === name) image.saved = renamed;
      }
    });
    return renamed;
  }

  // Deletes a saved file. An area's copy of a URL goes back to the URL; an upload leaves the area.
  async deleteSaved(name) {
    fs.rmSync(this.savedPath(name), { force: true });
    await this.update((state) => {
      for (const group of Object.values(state.areas)) {
        group.images = group.images
          .map((image) => (image.saved === name ? (image.url ? { url: image.url } : null) : image))
          .filter(Boolean);
      }
    });
  }

  // Calls onChange when state.json or a saved file changes, here or in another workspace.
  // Returns a disposable. A burst of events (an atomic write is two) calls onChange once.
  watch(onChange) {
    fs.mkdirSync(this.savedDirectory, { recursive: true });
    let timer = null;
    const changed = (event, name) => {
      if (String(name ?? '').endsWith('.tmp')) return;
      clearTimeout(timer);
      timer = setTimeout(onChange, 100);
    };
    const watchers = [fs.watch(this.directory, changed), fs.watch(this.savedDirectory, changed)];
    return { dispose: () => { clearTimeout(timer); for (const watcher of watchers) watcher.close(); } };
  }
}

module.exports = { Store, normalizeState, savedName };
