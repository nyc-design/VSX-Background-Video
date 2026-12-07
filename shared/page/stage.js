// The stage both page scripts (Background Video's player and Background Images) paint on. Each
// says whether it draws behind the UI and which areas its pictures cover; the stage merges those
// into one see-through stylesheet (see-through.js) and a black page backing.
//
// Each extension bundles this file, so the page can hold two copies of it. The first copy to run
// creates the stage on globalThis and the other uses it. A newer copy (higher STAGE_VERSION)
// replaces an older stage and keeps what each script last told it.
import { setSeeThrough } from './see-through.js';

const STAGE_KEY = Symbol.for('background-view.stage');
const STAGE_VERSION = 1;

// The layers behind the UI, bottom first: a full-window image, a part's image, then the video.
// Over the UI, the video sits at OVER and the subtitles and labels at TOP.
export const Z_INDEX = { fullscreenImage: '-3', partImage: '-2', video: '-1', over: '99998', top: '99999' };

function createStage(states) {
  return {
    version: STAGE_VERSION,
    // Each script's last state, e.g. 'images' → { behind: true, covered: ['sidebar'] }.
    states,
    apply() {
      const behind = [...states.values()].filter((state) => state.behind);
      const enabled = behind.length > 0;
      setSeeThrough(enabled, new Set(behind.flatMap((state) => state.covered)));
      document.body.style.background = enabled ? '#000' : '';
    },
    dispose() {
      setSeeThrough(false);
      document.body.style.background = '';
    },
  };
}

function currentStage() {
  const existing = globalThis[STAGE_KEY];
  if (existing && existing.version >= STAGE_VERSION) return existing;
  const stage = createStage(new Map(existing?.states ?? []));
  existing?.dispose();
  globalThis[STAGE_KEY] = stage;
  stage.apply();
  return stage;
}

// A script's handle on the stage, e.g. joinStage('video').update({ behind: true, covered: new Set(['editor']) }).
// Each update goes to the current stage, which may have been replaced since the script joined.
export function joinStage(source) {
  return {
    update({ behind, covered }) {
      const stage = currentStage();
      stage.states.set(source, { behind: Boolean(behind), covered: [...covered] });
      stage.apply();
    },
  };
}
