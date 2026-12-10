// Shared by the extension host (extension.js), the side pane (pane.js) and the workbench page (player.js).
export { isChildFrame } from '../../../shared/frames.js';

// Each side of the pane ↔ page channel acts only on messages carrying the other side's name.
export const PAGE_SOURCE = 'background-video-page';
export const PANE_SOURCE = 'background-video-pane';
// The Trusted Types policy the player makes its Worker's URL with in the desktop app, whose page
// accepts a Worker URL only from a policy its workbench.html names (shared/host/page-install.js adds this one).
export const WORKER_POLICY = 'backgroundVideo';
export const PLAYER_NOT_RUNNING = 'the player isn\'t running in this window. Open the Background Video side bar, or reload the window.';

// The display settings the page applies, each saved as backgroundVideo.<key>.
export const DISPLAY_KEYS = ['show', 'opacity', 'volume', 'audioDelay', 'fit', 'area', 'seeThrough', 'subtitleLayer'];
export const SKIP_FORWARD_SECONDS = 30;
export const SKIP_BACK_SECONDS = 10;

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
