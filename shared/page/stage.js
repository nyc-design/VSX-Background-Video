// The stage both page scripts (Background Video's player and Background Images) paint on. Each
// says whether it draws behind the UI and which areas its pictures cover; the stage merges those
// into one see-through stylesheet (see-through.js) and a black page backing.
//
// Ctrl+Alt+H hides every picture and puts the theme back, in every window of the browser, and again
// shows them. The choice is kept in localStorage, so a reload keeps it. A script marks each element
// it draws with markLayer, and one CSS rule hides them all; the video's sound keeps playing.
//
// Each extension bundles this file, so the page can hold two copies of it. The first copy to run
// creates the stage on globalThis and the other uses it. A newer copy (higher STAGE_VERSION)
// replaces an older stage and keeps what each script last told it.
import { setSeeThrough } from './see-through.js';
import { matchesShortcut, parseShortcut } from './shortcuts.js';

const STAGE_KEY = Symbol.for('background-view.stage');
const STAGE_VERSION = 3;
export const HIDE_SHORTCUT = 'Ctrl+Alt+H';
const HIDDEN_KEY = 'background-view:hidden';
const LAYER_ATTRIBUTE = 'data-background-view-layer';
const HIDDEN_CLASS = 'background-view-hidden';
// Fired on window when Ctrl+Alt+H hides or shows the pictures, e.g. so a looping video can pause.
export const HIDDEN_EVENT = 'background-view:hidden';

// The layers behind the UI, bottom first: a full-window image, a part's image, then the video.
// Over the UI, the video sits at OVER and the subtitles and labels at TOP.
export const Z_INDEX = { fullscreenImage: '-3', partImage: '-2', video: '-1', over: '99998', top: '99999' };

// Marks an element the stage hides with Ctrl+Alt+H, e.g. the video's canvas.
export function markLayer(element) {
  element.setAttribute(LAYER_ATTRIBUTE, '');
  return element;
}

function readHidden() {
  try {
    return localStorage.getItem(HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}

function createStage(states) {
  const listeners = new AbortController();
  const style = document.createElement('style');
  style.textContent = `html.${HIDDEN_CLASS} [${LAYER_ATTRIBUTE}] { display: none !important; }`;
  document.head.append(style);
  // A short note in the corner, so a hidden background isn't a mystery later.
  const note = document.createElement('div');
  note.style.cssText = `position:fixed;right:12px;bottom:32px;z-index:${Z_INDEX.top};pointer-events:none;display:none;padding:4px 8px;border-radius:4px;`
    + 'font:12px system-ui,sans-serif;color:#fff;background:rgba(0,0,0,.7);';
  document.body.append(note);
  let noteTimer;

  const stage = {
    version: STAGE_VERSION,
    // Each script's last state, e.g. 'images' → { behind: true, covered: ['sidebar'] }.
    states,
    hidden: readHidden(),
    apply() {
      const behind = stage.hidden ? [] : [...states.values()].filter((state) => state.behind);
      const enabled = behind.length > 0;
      setSeeThrough(enabled, new Set(behind.flatMap((state) => state.covered)));
      document.body.style.background = enabled ? '#000' : '';
      document.documentElement.classList.toggle(HIDDEN_CLASS, stage.hidden);
    },
    setHidden(hidden, announce) {
      if (hidden === stage.hidden) return;
      stage.hidden = hidden;
      stage.apply();
      window.dispatchEvent(new Event(HIDDEN_EVENT));
      if (!announce) return;
      note.textContent = hidden ? `Background hidden · ${HIDE_SHORTCUT} shows it` : 'Background shown';
      note.style.display = 'block';
      clearTimeout(noteTimer);
      noteTimer = setTimeout(() => { note.style.display = 'none'; }, 2500);
    },
    dispose() {
      listeners.abort();
      style.remove();
      note.remove();
      setSeeThrough(false);
      document.body.style.background = '';
      document.documentElement.classList.remove(HIDDEN_CLASS);
    },
  };

  const shortcut = parseShortcut(HIDE_SHORTCUT);
  window.addEventListener('keydown', (event) => {
    if (!matchesShortcut(event, shortcut)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    stage.setHidden(!stage.hidden, true);
    try {
      localStorage.setItem(HIDDEN_KEY, stage.hidden ? '1' : '0');
    } catch {
      // This window still toggles.
    }
  }, { capture: true, signal: listeners.signal });
  // Another window of this browser pressed it.
  window.addEventListener('storage', (event) => {
    if (event.key === HIDDEN_KEY) stage.setHidden(event.newValue === '1', true);
  }, { signal: listeners.signal });
  return stage;
}

function currentStage() {
  const existing = globalThis[STAGE_KEY];
  if (existing && existing.version >= STAGE_VERSION) return existing;
  existing?.dispose();
  const stage = createStage(new Map(existing?.states ?? []));
  globalThis[STAGE_KEY] = stage;
  stage.apply();
  return stage;
}

// A script's handle on the stage, e.g. joinStage('video').update({ behind: true, covered: new Set(['editor']) }).
// Joining sets up the stage, so Ctrl+Alt+H works before anything is drawn.
// Each update goes to the current stage, which may have been replaced since the script joined.
export function joinStage(source) {
  currentStage();
  return {
    hidden: () => currentStage().hidden,
    update({ behind, covered }) {
      const stage = currentStage();
      stage.states.set(source, { behind: Boolean(behind), covered: [...covered] });
      stage.apply();
    },
  };
}
