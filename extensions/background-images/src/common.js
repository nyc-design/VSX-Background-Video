// Shared by the extension host, the side pane (pane.js) and the workbench page (page.js).

// The pane tags what it sends the page, so the page can tell it apart from other messages.
export const PANE_SOURCE = 'background-images-pane';
// The page tags what it sends the pane, e.g. a video this browser can't play.
export const PAGE_SOURCE = 'background-images-page';

// The areas that can hold images, bottom layer first, with their names in the pane.
export const AREAS = {
  fullscreen: 'Full window',
  editor: 'Editor',
  sidebar: 'Side bar',
  auxiliarybar: 'Secondary side bar',
  panel: 'Panel',
};
export const FITS = { cover: 'Cover (fill, crop edges)', contain: 'Contain (whole image)' };
// The rotation intervals the pane's slider steps through, in seconds.
export const ROTATION_STOPS = [10, 30, 60, 120, 300, 600, 900, 1800, 3600];
export const DEFAULT_ROTATION_SECONDS = 300;
export const DEFAULT_OPACITY = 0.4;
export const MAX_FILE_BYTES = 50 * 2 ** 20;

// An area can show short videos too, muted and looping, like an animated image.
export const isVideoFile = (name) => /\.(mp4|m4v|mov|webm)$/i.test(name);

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

// How an image is shown in lists: a saved image by its name, a URL by its file name.
export function imageLabel(image) {
  if (image.saved) return image.saved;
  try {
    return decodeURIComponent(new URL(image.url).pathname.split('/').filter(Boolean).pop() ?? image.url);
  } catch {
    return String(image.url);
  }
}
