// What Background Images remembers, in two state.json files:
//  - the default one, in the extension's global storage, which every window of this editor shares:
//    Show images, See-through UI, and each area's images, opacity, fit and rotation. Beside it is the
//    saved/ folder of image files that must outlive their URL (uploads, and URLs the user chose to save);
//  - a workspace's own one, in the extension's storage for the opened folder, which holds the areas
//    that folder shows its own images in.
// An editor may share its global storage between machines or containers, so another one can change
// either file at any time (see watch).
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

// One area with every field filled in, e.g.
// { images: [{ url }], current: 0, opacity: 0.4, fit: 'cover', rotate: false, interval: 300 }.
// current is the image the area shows, and the one rotation starts from.
function normalizeGroup(group, fallbackOpacity = DEFAULT_OPACITY) {
  const interval = Number(group?.interval);
  const images = (Array.isArray(group?.images) ? group.images : []).map(normalizeImage).filter(Boolean);
  const current = Math.trunc(Number(group?.current));
  return {
    images,
    current: current > 0 && current < images.length ? current : 0,
    opacity: asOpacity(group?.opacity) ?? fallbackOpacity,
    fit: Object.hasOwn(FITS, group?.fit) ? group.fit : 'cover',
    rotate: Boolean(group?.rotate),
    interval: interval >= ROTATION_STOPS[0] ? interval : DEFAULT_ROTATION_SECONDS,
  };
}

// The default state.json with every field filled in, e.g.
// { enabled: true, seeThrough: true, areas: { editor: { images: [{ url }], current: 0, ... }, ... } }.
// Before opacity was per area, one opacity applied to every area, so it is each area's starting value.
function normalizeState(value) {
  const sharedOpacity = asOpacity(value?.opacity) ?? DEFAULT_OPACITY;
  return {
    enabled: value?.enabled !== false,
    seeThrough: value?.seeThrough !== false,
    areas: Object.fromEntries(Object.keys(AREAS).map((area) => [area, normalizeGroup(value?.areas?.[area], sharedOpacity)])),
  };
}

// A workspace's state.json: the same areas, each with own, which says whether the workspace shows its
// own images there, e.g. { areas: { editor: { own: true, images: [{ url }], ... }, panel: { own: false, ... } } }.
// An area with own off keeps its list, so switching it back on brings the list back.
function normalizeWorkspaceState(value) {
  return {
    areas: Object.fromEntries(Object.keys(AREAS).map((area) => [area, { own: value?.areas?.[area]?.own === true, ...normalizeGroup(value?.areas?.[area]) }])),
  };
}

// What a window shows: the default state, with each area the workspace has its own images for taken
// from the workspace. Each area says which it is (own), and workspace says whether a folder is open.
function effectiveState(defaults, workspace) {
  return {
    ...defaults,
    workspace: Boolean(workspace),
    areas: Object.fromEntries(Object.entries(defaults.areas).map(([area, group]) => [area, workspace?.areas[area].own ? workspace.areas[area] : { own: false, ...group }])),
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

// Points every area at a saved file's new name, or (renamed null) drops the file from them:
// an area's copy of a URL goes back to the URL, and an upload leaves the area.
function replaceSaved(state, name, renamed) {
  for (const group of Object.values(state.areas)) {
    group.images = group.images
      .map((image) => (image.saved !== name ? image : renamed ? { ...image, saved: renamed } : image.url ? { url: image.url } : null))
      .filter(Boolean);
  }
}

// One state.json in directory, filled in by normalize, e.g. new StateFile(storagePath, normalizeWorkspaceState).
class StateFile {
  constructor(directory, normalize) {
    this.directory = directory;
    this.normalize = normalize;
    this.stateFile = path.join(directory, STATE_FILE);
    this.updates = Promise.resolve();
  }

  read() {
    try {
      return this.normalize(JSON.parse(fs.readFileSync(this.stateFile, 'utf8')));
    } catch {
      return this.normalize({});
    }
  }

  // Changes the state with change(state) and saves it. Updates run one at a time and each reads the
  // file first, so two quick changes (Rotate, then the interval) don't both start from the same state.
  update(change) {
    const update = this.updates.then(() => {
      const state = this.read();
      change(state);
      fs.mkdirSync(this.directory, { recursive: true });
      writeAtomically(this.stateFile, `${JSON.stringify(this.normalize(state), null, 2)}\n`);
      return state;
    });
    this.updates = update.then(() => {}, () => {});
    return update;
  }

  // The folders whose changes matter to the state.
  watchedDirectories() {
    return [this.directory];
  }

  // Calls onChange when the state changes, here or from another window, container or machine.
  // Returns a disposable. A burst of events (an atomic write is two) calls onChange once.
  // Some shared folders (network drives, some container mounts) don't report another machine's
  // writes, so the extension also reads the state again when its window gets the focus.
  watch(onChange) {
    for (const directory of this.watchedDirectories()) fs.mkdirSync(directory, { recursive: true });
    let timer = null;
    const changed = (event, name) => {
      if (String(name ?? '').endsWith('.tmp')) return;
      clearTimeout(timer);
      timer = setTimeout(onChange, 100);
    };
    const watchers = this.watchedDirectories().map((directory) => fs.watch(directory, changed));
    return { dispose: () => { clearTimeout(timer); for (const watcher of watchers) watcher.close(); } };
  }
}

// The default state and the saved files. directory is the extension's global storage folder.
class Store extends StateFile {
  constructor(directory) {
    super(directory, normalizeState);
    this.savedDirectory = path.join(directory, SAVED_FOLDER);
  }

  watchedDirectories() {
    return [this.directory, this.savedDirectory];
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

  // Renames a saved file, keeping its extension, and points every area at the new name, here and in
  // others (this window's workspace state). Another workspace's own list keeps the old name and shows
  // the image as missing, because its state can't be reached from here.
  async renameSaved(name, wantedName, others = []) {
    const extension = path.extname(name).slice(1);
    const taken = new Set(this.savedFiles().map((file) => file.name).filter((existing) => existing !== name));
    const renamed = savedName(wantedName, extension, taken);
    if (renamed === name) return name;
    fs.renameSync(this.savedPath(name), this.savedPath(renamed));
    for (const states of [this, ...others]) await states.update((state) => replaceSaved(state, name, renamed));
    return renamed;
  }

  // Deletes a saved file. An area's copy of a URL goes back to the URL; an upload leaves the area.
  async deleteSaved(name, others = []) {
    fs.rmSync(this.savedPath(name), { force: true });
    for (const states of [this, ...others]) await states.update((state) => replaceSaved(state, name, null));
  }
}

module.exports = { StateFile, Store, normalizeState, normalizeWorkspaceState, effectiveState, savedName };
