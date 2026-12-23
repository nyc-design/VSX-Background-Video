// Where the page draws a picture: the whole window, or one of the workbench parts. target is the window
// drawn in: this one, or one of its floating windows (floating-windows.js), which has an editor part only.
import { partSelector } from './parts.js';

const WORKBENCH_READY = partSelector('editor');

// The area's box in CSS pixels, or null while its part is hidden (a closed panel, say) or not yet rendered.
export function areaRect(area, target = window) {
  if (area === 'fullscreen') return { left: 0, top: 0, width: target.innerWidth, height: target.innerHeight };
  const rect = target.document.querySelector(partSelector(area))?.getBoundingClientRect();
  return rect?.width && rect.height ? rect : null;
}

// Resolves once the workbench has rendered its parts in target, shortly after the page script runs.
// The observers are target's own, because a window's observer only reports on that window's document.
/** @type {(target: Window & typeof globalThis) => Promise<void>} */
const workbenchReady = (target) => new Promise((resolve) => {
  if (target.document.querySelector(WORKBENCH_READY)) return resolve();
  const observer = new target.MutationObserver(() => {
    if (!target.document.querySelector(WORKBENCH_READY)) return;
    observer.disconnect();
    resolve();
  });
  observer.observe(target.document.body, { childList: true, subtree: true });
});

// Calls onResize when the window or one of the watched areas changes size. A part also resizes
// without a window resize, when the side bar or panel next to it opens, closes or is dragged.
// Nothing is observed while no area is watched.
export function createAreaWatcher(onResize, target = window) {
  const observer = new target.ResizeObserver(() => onResize());
  let watched = '';
  const watch = (areas, force = false) => {
    const key = [...areas].sort().join();
    if (key === watched && !force) return;
    watched = key;
    observer.disconnect();
    if (!areas.size) return;
    observer.observe(target.document.documentElement);
    for (const area of areas) {
      const part = area === 'fullscreen' ? null : target.document.querySelector(partSelector(area));
      if (part) observer.observe(part);
    }
  };
  // The parts don't exist until the workbench renders, so the areas are observed again then.
  workbenchReady(target).then(() => {
    if (watched) watch(new Set(watched.split(',')), true);
    onResize();
  });
  return watch;
}
