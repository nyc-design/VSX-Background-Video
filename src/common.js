// Shared by the extension host (extension.js), the side pane (pane.js) and the workbench page (player.js).

// Each side of the pane ↔ page channel acts only on messages carrying the other side's name.
export const PAGE_SOURCE = 'background-video-page';
export const PANE_SOURCE = 'background-video-pane';
export const PLAYER_NOT_RUNNING = 'the player isn\'t running in this window. Reload the window after installing or updating the extension.';

// The display settings the page applies, each saved as backgroundVideo.<key>.
export const DISPLAY_KEYS = ['opacity', 'volume', 'fit', 'area', 'seeThrough', 'subtitleLayer'];
export const SKIP_FORWARD_SECONDS = 30;
export const SKIP_BACK_SECONDS = 10;

// The areas that can hold background images, bottom layer first, with their names in the pane.
// The video's area (backgroundVideo.area) is one of the first two.
export const IMAGE_AREAS = {
  fullscreen: 'Full window',
  editor: 'Editor',
  sidebar: 'Side bar',
  auxiliarybar: 'Secondary side bar',
  panel: 'Panel',
};
// The rotation intervals the pane's slider steps through, in seconds.
export const ROTATION_STOPS = [10, 30, 60, 120, 300, 600, 900, 1800, 3600];
export const DEFAULT_ROTATION_SECONDS = 300;

// 45 → "45 s", 300 → "5 min", 3600 → "1 h".
export function formatInterval(seconds) {
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 3600)} h`;
}

// The slider position of the stop nearest to seconds, e.g. 290 → 4 (300 s).
export function rotationStopIndex(seconds) {
  let nearest = 0;
  for (let index = 1; index < ROTATION_STOPS.length; index += 1) {
    if (Math.abs(ROTATION_STOPS[index] - seconds) < Math.abs(ROTATION_STOPS[nearest] - seconds)) nearest = index;
  }
  return nearest;
}

// 3725 → "1:02:05", 125 → "2:05".
export function formatTime(seconds) {
  const whole = Math.max(0, Math.floor(seconds || 0));
  const hours = Math.floor(whole / 3600);
  const minutes = String(Math.floor((whole % 3600) / 60)).padStart(hours ? 2 : 1, '0');
  return `${hours ? `${hours}:` : ''}${minutes}:${String(whole % 60).padStart(2, '0')}`;
}

// Credentials stay out of storage keys and anything shown, e.g. https://user:pass@host/a.mkv → https://host/a.mkv.
export function withoutCredentials(url) {
  try {
    const parsed = new URL(url);
    parsed.username = parsed.password = '';
    return parsed.href;
  } catch {
    return String(url ?? '');
  }
}

export const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

// Lets paused loops wait for a change instead of polling: wait() resolves at the next notify(),
// e.g. the audio decoder waits while paused until play() notifies.
export function createWakeup() {
  let waiters = [];
  return {
    wait: () => new Promise((resolve) => waiters.push(resolve)),
    notify() {
      const woken = waiters;
      waiters = [];
      for (const resolve of woken) resolve();
    },
  };
}

// Whether child is one of parent's frames. VS Code sets window.parent = window inside a webview,
// so a frame's real parent is found from the parent's side.
export function isChildFrame(parent, child) {
  try {
    for (let index = 0; index < parent.length; index += 1) if (parent[index] === child) return true;
  } catch {
    // parent isn't a window, or can't be read.
  }
  return false;
}
