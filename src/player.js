// Runs in the workbench page. Demuxes the video with mediabunny over HTTP range
// requests. Where the browser's Media Source Extensions take the video codec (Safari:
// H.264 and HEVC), the video is remuxed into a muted <video> (see native-video.js);
// otherwise it is decoded with WebCodecs and drawn to a canvas (see playback.js). Audio
// always goes through Web Audio, so every audio codec works the same way on both paths.
//
// Each browser window plays on its own: what it plays lives in this page (and its
// sessionStorage, so a reload resumes), and commands and display settings arrive only
// through this window's side pane.
//
// With no video open, or a paused one, nothing here runs: no timer, no animation frame, no
// observer, and the AudioContext (if any) is suspended. Only message and storage listeners wait.
// Background images (image-layers.js) add a timer only for an area that rotates.
import { setSeeThrough } from './see-through.js';
import { matchesShortcut, parseShortcut } from './shortcuts.js';
import { areaRect, createAreaWatcher } from './areas.js';
import { LAYERS_URL, createImageLayers } from './image-layers.js';
import { DISPLAY_KEYS, PAGE_SOURCE, PANE_SOURCE, SKIP_BACK_SECONDS, SKIP_FORWARD_SECONDS, formatTime, isChildFrame, withoutCredentials } from './common.js';

// The player engine and mediabunny (about 775 KB together) load with the first video, not with every editor window.
let engine = null;
const loadEngine = async () => (engine ??= await Promise.all([import('mediabunny'), import('./playback.js'), import('./native-video.js')]));

// Safari's WebCodecs has no decoder for these, so WebAssembly decoders (mediabunny's
// libavcodec extensions, and wasm-audio-decoders for FLAC and multichannel Opus)
// load on demand, only when a file's audio needs one.
const extensionDecoders = {
  ac3: () => import('@mediabunny/ac3').then((module) => module.registerAc3Decoder()),
  eac3: () => import('@mediabunny/ac3').then((module) => module.registerAc3Decoder()),
  dts: () => import('@mediabunny/dts').then((module) => module.registerDtsDecoder()),
  truehd: () => import('@mediabunny/truehd').then((module) => module.registerTrueHdDecoder()),
  flac: () => import('./wasm-audio-decoders.js').then((module) => module.registerFlacDecoder()),
  opus: () => import('./wasm-audio-decoders.js').then((module) => module.registerOpusDecoder()),
};
// Each decoder registers once per page: registering FLAC or Opus again would add a second decoder.
const registeredDecoders = new Set();

// UrlSource's cache must hold playback.js's read-ahead (96 MB at most) plus what's being decoded.
const CACHE_BYTES = 128 * 2 ** 20;
const SAVE_POSITION_MS = 5000;
const STATUS_MS = 500;
const SUBTITLE_MS = 100;
const STATS_MS = 1000;
// The workbench gives each webview host iframe a URL with ?extensionId=<this id> (set by build.mjs).
const EXTENSION_ID = __EXTENSION_ID__;

const positionKey = (url) => `background-video:position:${withoutCredentials(url)}`;

// Exactly one surface shows the picture: the canvas, or a native player's own <video>.
// Each native player gets a fresh <video>, because Safari can leave a reused one black after its
// MediaSource is replaced (an H.264 film, then an HEVC one), while the sound plays on.
// Behind the UI, a black backing under the video hides any background image in its area.
const canvas = document.createElement('canvas');
canvas.style.cssText = 'position:fixed;pointer-events:none;display:none;object-fit:cover;';
const videoBacking = document.createElement('div');
videoBacking.style.cssText = 'position:fixed;pointer-events:none;display:none;z-index:-1;background:#000;';
let videoElement = null;
const surfaces = () => (videoElement ? [canvas, videoElement] : [canvas]);
const activeSurface = () => videoElement ?? canvas;
function createVideoElement() {
  const element = document.createElement('video');
  element.style.cssText = canvas.style.cssText;
  canvas.after(element);
  return element;
}
// Frees what the last video held on screen: its <video>, and the canvas's pixels.
function clearSurfaces() {
  videoElement?.remove();
  videoElement = null;
  canvas.width = canvas.height = 0;
  canvas.style.display = 'none';
}
const label = document.createElement('div');
label.style.cssText = 'position:fixed;pointer-events:none;z-index:99999;display:none;padding:4px 8px;border-radius:4px;'
  + 'font:12px system-ui,sans-serif;color:#fff;background:rgba(0,0,0,.6);transition:opacity .4s;';
const subtitleBox = document.createElement('div');
subtitleBox.style.cssText = 'position:fixed;pointer-events:none;z-index:99999;display:none;text-align:center;white-space:pre-line;'
  + 'font-family:system-ui,sans-serif;font-weight:600;color:#fff;line-height:1.25;'
  + 'text-shadow:0 0 3px #000,0 0 3px #000,1px 1px 2px #000,-1px -1px 2px #000;';
// The stats overlay sits in the area's top-left corner, for diagnosing stutter.
const statsBox = document.createElement('div');
statsBox.style.cssText = 'position:fixed;pointer-events:none;z-index:99999;display:none;padding:6px 8px;border-radius:4px;white-space:pre;'
  + 'font:11px ui-monospace,monospace;color:#fff;background:rgba(0,0,0,.7);';
document.body.append(videoBacking, canvas, label, subtitleBox, statsBox);
const images = createImageLayers();

// How the page shows the video: the shared backgroundVideo.* settings, which the pane passes on.
// The last ones seen are kept in localStorage, so a reload looks right before the pane has loaded.
// layers are the background images (see image-layers.js).
const DISPLAY_STORAGE_KEY = 'background-video:display';
const view = { opacity: 0.4, volume: 1, fit: 'cover', area: 'fullscreen', seeThrough: true, subtitleLayer: 'video', layers: {} };
let shortcuts = { togglePlay: 'Ctrl+Alt+P', skipForward: 'Ctrl+Alt+.', skipBack: 'Ctrl+Alt+,' };
try {
  const cached = JSON.parse(localStorage.getItem(DISPLAY_STORAGE_KEY) ?? '{}');
  for (const key of [...DISPLAY_KEYS, 'layers']) if (cached[key] !== undefined) view[key] = cached[key];
  if (cached.shortcuts) shortcuts = cached.shortcuts;
} catch {
  // Keep the defaults.
}
const SHORTCUT_COMMANDS = { togglePlay: ['togglePlay'], skipForward: ['skip', SKIP_FORWARD_SECONDS], skipBack: ['skip', -SKIP_BACK_SECONDS] };
const parseShortcuts = () => Object.entries(SHORTCUT_COMMANDS)
  .map(([name, command]) => [parseShortcut(shortcuts[name]), command])
  .filter(([shortcut]) => shortcut);
let parsedShortcuts = parseShortcuts();

// What this window plays. authorization is a Basic header for Library files, so it is
// kept in sessionStorage (this tab only, gone when the tab closes), never localStorage.
const SESSION_KEY = 'background-video:session';
const WINDOW_KEY = 'background-video:window';
let session = { url: '', authorization: '', paused: false, subtitle: -1 };
const saveSession = () => sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
let player = null;
let subtitles = null;
let subtitleTrack = null;
let loading = false;
let error = '';
let statsVisible = false;
let labelTimer;

function showLabel(text, milliseconds = 2500) {
  label.textContent = text;
  label.style.display = 'block';
  label.style.opacity = '1';
  clearTimeout(labelTimer);
  labelTimer = setTimeout(() => { label.style.opacity = '0'; }, milliseconds);
}

function showTime(prefix = '') {
  if (player) showLabel(`${prefix}${formatTime(player.time())} / ${formatTime(player.duration)}`);
}

// One AudioContext per page, made with the first video and never closed. Safari starts it only
// from a click or key press in the page, and once it has started, resume() works without one.
// It is suspended whenever nothing plays, which releases the audio hardware.
let audioContext = null;
let gainNode = null;
let audioStarted = false;
const wantsPlayback = () => Boolean(player) && !session.paused && !player.ended;
const needsClick = () => Boolean(player) && !session.paused && !audioStarted;
function audioOutput() {
  if (!audioContext) {
    audioContext = new AudioContext();
    gainNode = audioContext.createGain();
    gainNode.gain.value = view.volume;
    gainNode.connect(audioContext.destination);
    const gestures = new AbortController();
    const startFromGesture = () => { if (wantsPlayback()) audioContext.resume(); };
    window.addEventListener('pointerdown', startFromGesture, { capture: true, signal: gestures.signal });
    window.addEventListener('keydown', startFromGesture, { capture: true, signal: gestures.signal });
    audioContext.addEventListener('statechange', () => {
      if (audioContext.state === 'running' && !audioStarted) {
        audioStarted = true;
        gestures.abort();
      }
      syncPlayback();
      sendStatus();
    });
  }
  return { context: audioContext, output: gainNode };
}

// Plays when wanted and the AudioContext runs; otherwise pauses and suspends the AudioContext.
// A resume answers through statechange, which calls this again.
function syncPlayback() {
  if (!audioContext) return;
  if (!wantsPlayback()) {
    if (player?.playing) player.pause();
    if (audioContext.state === 'running') audioContext.suspend();
  } else if (audioContext.state !== 'running') {
    audioContext.resume().catch(() => {});
  } else if (!player.playing) {
    player.play();
  }
}

// "over" draws the pictures above the UI at partial opacity, which works with any theme.
// See-through draws them under the UI, and makes the theme's backgrounds transparent (see-through.js).
function applyView() {
  const imageAreas = images.update(view.layers, { opacity: view.opacity, fit: view.fit, behind: view.seeThrough });
  const videoBehind = view.seeThrough && Boolean(player);
  for (const surface of surfaces()) {
    surface.style.opacity = String(view.opacity);
    surface.style.objectFit = view.fit;
    surface.style.zIndex = view.seeThrough ? '-1' : '99998';
  }
  videoBacking.style.display = videoBehind ? 'block' : 'none';
  const behind = view.seeThrough && (Boolean(player) || imageAreas.size > 0);
  document.body.style.background = behind ? '#000' : '';
  const covered = new Set(imageAreas);
  if (player) covered.add(view.area);
  setSeeThrough(behind, covered);
  watchVideoArea(player ? new Set([view.area]) : new Set());
  // "video" paints subtitles in the video's layer at its opacity; "top" keeps them solid above the code.
  const withVideo = view.subtitleLayer === 'video';
  subtitleBox.style.zIndex = withVideo ? activeSurface().style.zIndex : '99999';
  subtitleBox.style.opacity = withVideo ? String(view.opacity) : '1';
  if (gainNode) gainNode.gain.value = view.volume;
  layout();
}

function showSubtitles() {
  const text = player && subtitleTrack ? subtitleTrack.text(player.time()) : '';
  if (subtitleBox.textContent === text) return;
  subtitleBox.textContent = text;
  subtitleBox.style.display = text ? 'block' : 'none';
}

// The video's area, or the whole window until the editor part has rendered.
const videoRect = () => areaRect(view.area) ?? areaRect('fullscreen');

// Positions the picture over the editor part or the whole window, and the label in that area's corner.
// Styles are only written when the area moved, so an unchanged layout costs no restyle.
let laidOut = '';
function layout() {
  const rect = videoRect();
  const key = `${rect.left},${rect.top},${rect.width},${rect.height},${view.fit}`;
  if (key === laidOut) return;
  laidOut = key;
  player?.resize({ rect, fit: view.fit });
  for (const surface of [videoBacking, ...surfaces()]) Object.assign(surface.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  Object.assign(label.style, { right: `${window.innerWidth - rect.left - rect.width + 12}px`, bottom: `${window.innerHeight - rect.top - rect.height + 12}px` });
  Object.assign(subtitleBox.style, {
    left: `${rect.left + rect.width * 0.1}px`,
    width: `${rect.width * 0.8}px`,
    bottom: `${window.innerHeight - rect.top - rect.height + rect.height * 0.06}px`,
    fontSize: `${Math.min(44, Math.max(16, rect.height * 0.042))}px`,
  });
}
// Observes the video's area while a video is open (see applyView).
const watchVideoArea = createAreaWatcher(() => layout());

// Listeners that only matter while a video is open, removed when it closes.
let playerListeners = null;
function watchPlayer(open) {
  if (open === Boolean(playerListeners)) return;
  if (!open) {
    playerListeners.abort();
    playerListeners = null;
    return;
  }
  playerListeners = new AbortController();
  const { signal } = playerListeners;
  window.addEventListener('keydown', runShortcut, { capture: true, signal });
  window.addEventListener('pagehide', savePosition, { signal });
  // requestAnimationFrame stops in a hidden tab while audio keeps going, so redraw from the current time on return.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) player?.resyncVideo(); }, { signal });
}

// A setInterval that runs only while wanted, e.g. the status clock while a video plays.
function intervalWhile(milliseconds, callback) {
  let timer = null;
  return (wanted) => {
    if (wanted && timer === null) timer = setInterval(callback, milliseconds);
    if (!wanted && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
}
const savePosition = () => {
  if (player && session.url) localStorage.setItem(positionKey(session.url), String(player.time()));
};
// The pane's clock and the saved position follow the film while it plays.
const runStatusClock = intervalWhile(STATUS_MS, () => sendStatus());
const runPositionSaver = intervalWhile(SAVE_POSITION_MS, savePosition);
const runSubtitles = intervalWhile(SUBTITLE_MS, showSubtitles);
const runStats = intervalWhile(STATS_MS, () => showStats());

function updateTimers() {
  const playing = Boolean(player?.playing);
  runStatusClock(playing);
  runPositionSaver(playing);
  runSubtitles(playing && Boolean(subtitleTrack));
  showSubtitles();
  const showingStats = statsVisible && Boolean(player);
  runStats(showingStats);
  watchInput(showingStats);
  if (!showingStats) statsBox.style.display = 'none';
}

// Called when a video opens or closes.
function playerChanged() {
  watchPlayer(Boolean(player));
  applyView();
  syncPlayback();
  updateTimers();
}

// Called by the player when playback starts or stops. At the end of the film the window
// counts as paused, and Play starts the film again.
function playbackChanged() {
  if (player?.ended && !session.paused) {
    session.paused = true;
    saveSession();
    syncPlayback();
  }
  updateTimers();
  sendStatus();
}

async function ensureDecoder(track) {
  const loader = extensionDecoders[track.codec];
  if (!loader || registeredDecoders.has(track.codec)) return;
  await loader();
  registeredDecoders.add(track.codec);
}

// Each call supersedes the one before: switching videos quickly must not leave an older
// player running, drawing into the same picture.
let openGeneration = 0;
let openController = null;
async function open(url, authorization) {
  const generation = ++openGeneration;
  openController?.abort();
  const controller = new AbortController();
  openController = controller;
  const { signal } = controller;
  const current = () => generation === openGeneration && !signal.aborted;
  player = null;
  subtitles = null;
  subtitleTrack = null;
  error = '';
  clearSurfaces();
  playerChanged();
  loading = Boolean(url);
  sendStatus();
  if (!url) return;

  function fail(caught) {
    if (!current()) return;
    controller.abort();
    player = null;
    loading = false;
    clearSurfaces();
    playerChanged();
    console.error('background-video:', caught);
    const message = String(caught?.message ?? caught);
    const hint = /load failed|failed to fetch|network/i.test(message)
      ? ' (the source may not allow cross-origin reads; try Safari\'s "Disable cross-origin restrictions")'
      : '';
    error = `${message}${hint}`;
    showLabel(`Background video: ${error}`, 10000);
    sendStatus();
  }
  try {
    loadSubtitles(url, authorization, current);
    const [media, { createPlayer }, { nativeMimeType }] = await loadEngine();
    signal.throwIfAborted();
    const { ALL_FORMATS, Input, UrlSource } = media;
    const requestInit = authorization ? { headers: { Authorization: authorization } } : {};
    const input = new Input({ formats: ALL_FORMATS, source: new UrlSource(url, { requestInit, maxCacheSize: CACHE_BYTES, parallelism: 2 }) });
    signal.addEventListener('abort', () => input.dispose(), { once: true });
    const videoTrack = await input.getPrimaryVideoTrack();
    signal.throwIfAborted();
    if (!videoTrack) throw new Error('the file has no video track');
    // WebCodecs and the canvas are used whenever the browser can decode the video, and a <video>
    // only as the fallback. In Safari's native window fullscreen, a playing <video> makes macOS
    // pace the whole window to the film (24 fps), so scrolling the editor stutters.
    let nativeType = await nativeMimeType(videoTrack);
    signal.throwIfAborted();
    if (typeof VideoDecoder === 'function' || !nativeType) {
      const canDecode = await videoTrack.canDecode();
      signal.throwIfAborted();
      if (canDecode) nativeType = null;
      else if (!nativeType) {
        const codec = videoTrack.codec ?? videoTrack.internalCodecId;
        throw new Error(/mpeg2|mpeg-2/i.test(String(codec))
          ? 'this is MPEG-2 video (DVD-era), which no browser can decode. Remux or re-encode it to H.264 or HEVC'
          : `this browser can't decode ${codec} video`);
      }
    }
    const audioTracks = [];
    for (const track of await input.getAudioTracks()) {
      signal.throwIfAborted();
      await ensureDecoder(track);
      signal.throwIfAborted();
      if (await track.canDecode()) audioTracks.push(track);
    }
    signal.throwIfAborted();
    if (nativeType) videoElement = createVideoElement();
    const created = await createPlayer({
      media,
      input,
      videoTrack,
      audioTracks,
      nativeType,
      audio: audioOutput(),
      canvas,
      videoElement,
      area: { rect: videoRect(), fit: view.fit },
      signal,
      onError: fail,
      onChange: playbackChanged,
      onNotice: showLabel,
    });
    if (!current()) return created.dispose();
    player = created;
    activeSurface().style.display = 'block';
    laidOut = '';
    playerChanged();
    const saved = Number(localStorage.getItem(positionKey(url)));
    if (saved > 0 && saved < player.duration - 5) player.seekTo(saved);
    syncPlayback();
    showTime(needsClick() ? 'Click in the editor to start · ' : '');
  } catch (caught) {
    fail(caught);
  } finally {
    if (current()) {
      loading = false;
      sendStatus();
    }
  }
}

// The subtitle list loads alongside the video, and the window's last choice is restored.
async function loadSubtitles(url, authorization, current) {
  let found = null;
  try {
    const { openSubtitles } = await import('./subtitles.js');
    found = await openSubtitles(url, authorization);
  } catch (caught) {
    console.error('background-video: subtitles', caught);
  }
  if (!current()) return;
  subtitles = found;
  if (subtitles && session.subtitle >= 0) await selectSubtitle(session.subtitle, { quiet: true });
  sendStatus();
}

// index -1 turns subtitles off.
async function selectSubtitle(index, { quiet = false } = {}) {
  subtitleTrack = null;
  session.subtitle = subtitles && index >= 0 && index < subtitles.tracks.length ? index : -1;
  saveSession();
  updateTimers();
  if (session.subtitle < 0) {
    if (!quiet) showLabel('Subtitles off');
    return;
  }
  const url = session.url;
  try {
    const track = await subtitles.selectTrack(session.subtitle);
    if (url !== session.url) return;
    subtitleTrack = track;
    updateTimers();
    if (!quiet) showLabel(`Subtitles: ${track.label}`);
  } catch (caught) {
    console.error('background-video: subtitles', caught);
    showLabel(`Subtitles: ${caught?.message ?? caught}`, 6000);
  }
}

function setPaused(paused) {
  session.paused = paused;
  saveSession();
  if (!paused && player.ended) player.seekTo(0);
  syncPlayback();
  showTime(paused ? 'Paused · ' : '');
}

function seek(seconds) {
  player.seekTo(seconds);
  savePosition();
  showSubtitles();
  syncPlayback();
  showTime();
}

function openUrl(url, authorization) {
  savePosition();
  session = { url, authorization, paused: false, subtitle: -1 };
  saveSession();
  return open(url, authorization);
}

// Commands from this window's pane, and from the keyboard shortcuts.
async function runCommand(type, value) {
  if (type === 'open') return openUrl(String(value?.url ?? ''), String(value?.authorization ?? ''));
  if (type === 'close') return openUrl('', '');
  if (!player) return;
  if (type === 'paused') setPaused(Boolean(value));
  if (type === 'togglePlay') setPaused(!session.paused);
  if (type === 'skip') seek(player.time() + Number(value));
  if (type === 'seek') seek(Number(value));
  if (type === 'audioTrack') showLabel(player.setAudioTrack(value));
  if (type === 'nextAudioTrack') showLabel(player.setAudioTrack(player.audioIndex + 1));
  if (type === 'subtitleTrack') await selectSubtitle(Number(value));
}

function runShortcut(event) {
  for (const [shortcut, [type, value]] of parsedShortcuts) {
    if (!matchesShortcut(event, shortcut)) continue;
    event.preventDefault();
    event.stopImmediatePropagation();
    runCommand(type, value).then(sendStatus);
    return;
  }
}

// The saved settings, sent by the pane when it loads and whenever they change, and the
// pane's own controls. A change is saved to localStorage, and the storage event passes it
// to the other windows' pages: VS Code doesn't tell an open window about another window's
// settings change.
const currentDisplay = () => ({ ...Object.fromEntries(DISPLAY_KEYS.map((key) => [key, view[key]])), shortcuts });
const sameValue = (left, right) => JSON.stringify(left) === JSON.stringify(right);
function applyDisplay(display, save = true) {
  let changed = false;
  for (const key of DISPLAY_KEYS) {
    if (display[key] !== undefined && display[key] !== view[key]) {
      view[key] = display[key];
      changed = true;
    }
  }
  if (display.layers && !sameValue(display.layers, view.layers)) {
    view.layers = display.layers;
    changed = true;
  }
  if (display.shortcuts && !sameValue(display.shortcuts, shortcuts)) {
    shortcuts = display.shortcuts;
    parsedShortcuts = parseShortcuts();
    changed = true;
  }
  if (!changed) return;
  if (save) localStorage.setItem(DISPLAY_STORAGE_KEY, JSON.stringify({ ...currentDisplay(), layers: view.layers }));
  applyView();
  sendStatus();
}
window.addEventListener('storage', (event) => {
  if (event.key !== DISPLAY_STORAGE_KEY || !event.newValue) return;
  try {
    applyDisplay(JSON.parse(event.newValue), false);
  } catch {
    // Ignore a malformed value.
  }
});

// The side pane is a webview: a cross-origin frame inside this page. It sends controls with
// postMessage, and this page answers each pane with its status. Each pane maps to its origin,
// and is forgotten once its frame is gone.
const panes = new Map();

// The workbench gives each webview host iframe a URL with ?extensionId=..., which no webview
// can change. A message counts only if it comes from a frame inside one of our host iframes.
function isOwnPane(source) {
  for (const iframe of document.querySelectorAll('iframe')) {
    let extensionId;
    try {
      extensionId = new URL(iframe.src, location.href).searchParams.get('extensionId');
    } catch {
      continue;
    }
    if (extensionId?.toLowerCase() !== EXTENSION_ID) continue;
    const host = iframe.contentWindow;
    if (host && (host === source || isChildFrame(host, source))) return true;
  }
  return false;
}
function sendStatus() {
  const status = {
    source: PAGE_SOURCE,
    url: withoutCredentials(session.url),
    loading,
    error,
    paused: session.paused,
    playing: Boolean(player?.playing),
    buffering: Boolean(player?.buffering),
    needsClick: needsClick(),
    time: player ? player.time() : 0,
    duration: player ? player.duration : 0,
    tracks: player ? player.audioTrackLabels : [],
    audioIndex: player ? player.audioIndex : 0,
    subtitles: subtitles ? subtitles.tracks : [],
    subtitleIndex: session.subtitle,
    stats: statsVisible,
    display: currentDisplay(),
  };
  for (const [pane, origin] of panes) {
    if (pane.closed) panes.delete(pane);
    else pane.postMessage(status, origin);
  }
}
window.addEventListener('message', async (event) => {
  const message = event.data;
  if (message?.source !== PANE_SOURCE || !event.source || !isOwnPane(event.source)) return;
  panes.set(event.source, event.origin);
  const { action, value } = message;
  if (DISPLAY_KEYS.includes(action)) applyDisplay({ [action]: value });
  if (action === 'display' && value) applyDisplay(value);
  if (action === 'stats') {
    statsVisible = Boolean(value);
    updateTimers();
  }
  await runCommand(action, value);
  sendStatus();
});

// The stats overlay: the player's counters, and how often this page gets animation frames.
// Page callback cadence is observable; macOS display presentation is not.
const pageFrames = { count: 0, start: 0, worstInput: 0, pendingInput: 0, running: false };
function countPageFrame(now) {
  if (!statsVisible || !player) {
    Object.assign(pageFrames, { count: 0, start: 0, worstInput: 0, pendingInput: 0, running: false });
    return;
  }
  pageFrames.count += 1;
  if (pageFrames.pendingInput) pageFrames.worstInput = Math.max(pageFrames.worstInput, now - pageFrames.pendingInput);
  pageFrames.pendingInput = 0;
  requestAnimationFrame(countPageFrame);
}
let inputListeners = null;
function watchInput(enabled) {
  if (enabled === Boolean(inputListeners)) return;
  if (!enabled) {
    inputListeners.abort();
    inputListeners = null;
    return;
  }
  inputListeners = new AbortController();
  const noteInput = (event) => { if (pageFrames.running && !pageFrames.pendingInput) pageFrames.pendingInput = event.timeStamp; };
  for (const type of ['keydown', 'wheel', 'pointerdown']) window.addEventListener(type, noteInput, { capture: true, passive: true, signal: inputListeners.signal });
}
function showStats() {
  const rect = activeSurface().getBoundingClientRect();
  Object.assign(statsBox.style, { display: 'block', left: `${rect.left + 12}px`, top: `${rect.top + 40}px` });
  const now = performance.now();
  const cadence = pageFrames.start ? Math.round(pageFrames.count * 1000 / (now - pageFrames.start)) : '…';
  statsBox.textContent = `${player.takeStatsLine()}\npage ${cadence} callbacks/s · input→callback ${Math.round(pageFrames.worstInput)} ms`;
  if (!pageFrames.running) {
    pageFrames.running = true;
    requestAnimationFrame(countPageFrame);
  }
  Object.assign(pageFrames, { count: 0, start: now, worstInput: 0 });
}

// A duplicated tab inherits this tab's sessionStorage, so it would play the same video.
// Each tab claims a window id; a tab whose id another open tab already holds starts empty.
async function restoreSession() {
  const instance = crypto.randomUUID();
  let windowId = sessionStorage.getItem(WINDOW_KEY);
  let duplicate = false;
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('background-video') : null;
  if (channel) {
    channel.onmessage = ({ data }) => {
      if (data?.type === 'claim' && data.windowId === windowId && data.instance !== instance) channel.postMessage({ type: 'taken', to: data.instance });
      if (data?.type === 'taken' && data.to === instance) duplicate = true;
    };
    if (windowId) {
      channel.postMessage({ type: 'claim', windowId, instance });
      // A busy tab can be slow to answer, so wait a full second; this only delays resuming after a reload.
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  if (!windowId || duplicate) {
    windowId = crypto.randomUUID();
    sessionStorage.setItem(WINDOW_KEY, windowId);
    sessionStorage.removeItem(SESSION_KEY);
  }
  try {
    session = { ...session, ...JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? '{}') };
  } catch {
    // Keep the empty session.
  }
  if (session.url) await open(session.url, session.authorization);
}

applyView();
restoreSession();
// The images the extension last synced, which may be newer than this browser's cached copy.
fetch(LAYERS_URL, { cache: 'no-cache' })
  .then((response) => (response.ok ? response.json() : null))
  .then((layers) => { if (layers) applyDisplay({ layers }); })
  .catch(() => {});
