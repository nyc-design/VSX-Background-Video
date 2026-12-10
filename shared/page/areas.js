// Where the page draws a picture: the whole window, or one of the workbench parts.
import { partSelector } from './parts.js';

const WORKBENCH_READY = partSelector('editor');

// The area's box in CSS pixels, or null while its part is hidden (a closed panel, say) or not yet rendered.
export function areaRect(area) {
  if (area === 'fullscreen') return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  const rect = document.querySelector(partSelector(area))?.getBoundingClientRect();
  return rect?.width && rect.height ? rect : null;
}

// Resolves once the workbench has rendered its parts, shortly after the player script runs.
/** @type {Promise<void>} */
export const workbenchReady = new Promise((resolve) => {
  if (document.querySelector(WORKBENCH_READY)) return resolve();
  const observer = new MutationObserver(() => {
    if (!document.querySelector(WORKBENCH_READY)) return;
    observer.disconnect();
    resolve();
  });
  observer.observe(document.body, { childList: true, subtree: true });
});

// Calls onResize when the window or one of the watched areas changes size. A part also resizes
// without a window resize, when the side bar or panel next to it opens, closes or is dragged.
// Nothing is observed while no area is watched.
export function createAreaWatcher(onResize) {
  const observer = new ResizeObserver(() => onResize());
  let watched = '';
  const watch = (areas, force = false) => {
    const key = [...areas].sort().join();
    if (key === watched && !force) return;
    watched = key;
    observer.disconnect();
    if (!areas.size) return;
    observer.observe(document.documentElement);
    for (const area of areas) {
      const part = area === 'fullscreen' ? null : document.querySelector(partSelector(area));
      if (part) observer.observe(part);
    }
  };
  // The parts don't exist until the workbench renders, so the areas are observed again then.
  workbenchReady.then(() => {
    if (watched) watch(new Set(watched.split(',')), true);
    onResize();
  });
  return watch;
}
