// Runs in the workbench page. Demuxes the video with mediabunny over HTTP range
// requests. Where the browser's Media Source Extensions take the video codec (Safari:
// H.264 and HEVC), the video is remuxed into a muted <video> (see native-video.js);
// otherwise it is decoded with WebCodecs and drawn to a canvas. Audio always goes
// through Web Audio, so every audio codec works the same way on both paths.
//
// Each browser window plays on its own: what it plays lives in this page (and its
// sessionStorage, so a reload resumes), and commands and display settings arrive only
// through this window's side pane. Nothing polls while no video is open.
import { openSubtitles } from './subtitles.js';
import { createNativeVideo, nativeMimeType } from './native-video.js';
import { contiguousBuffers } from './audio-timeline.js';

// mediabunny (about 440 KB) loads with the first video, not with every editor window.
let media = null;
const loadMedia = async () => (media ??= await import('mediabunny'));
const SAVE_POSITION_MS = 5000;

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
const registeredDecoders = new Set();

const formatTime = (seconds) => {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = String(Math.floor((whole % 3600) / 60)).padStart(hours ? 2 : 1, '0');
  return `${hours ? `${hours}:` : ''}${minutes}:${String(whole % 60).padStart(2, '0')}`;
};
// Credentials stay out of storage keys and anything shown, e.g. https://user:pass@host/a.mkv → https://host/a.mkv.
const withoutCredentials = (url) => {
  try {
    const parsed = new URL(url);
    parsed.username = parsed.password = '';
    return parsed.href;
  } catch {
    return url;
  }
};
const positionKey = (url) => `background-video:position:${withoutCredentials(url)}`;

const canvas = document.createElement('canvas');
canvas.style.cssText = 'position:fixed;pointer-events:none;display:none;object-fit:cover;';
// alpha: false lets the compositor treat the video as opaque, which is cheaper to blend.
const drawingContext = canvas.getContext('2d', { alpha: false });
let videoElement = document.createElement('video');
videoElement.style.cssText = canvas.style.cssText;
// Exactly one of the two shows the picture, depending on the open file (player.usesCanvas).
const surfaces = [canvas, videoElement];
const activeSurface = () => (player && !player.usesCanvas ? videoElement : canvas);
// Each native player gets a fresh <video>. Safari can leave a reused element black after its
// MediaSource is replaced, e.g. going from an H.264 film to an HEVC one, while the sound plays on.
function replaceVideoElement() {
  const fresh = document.createElement('video');
  fresh.style.cssText = videoElement.style.cssText;
  videoElement.replaceWith(fresh);
  videoElement = fresh;
  surfaces[1] = fresh;
}
const label = document.createElement('div');
label.style.cssText = 'position:fixed;pointer-events:none;z-index:99999;display:none;padding:4px 8px;border-radius:4px;'
  + 'font:12px system-ui,sans-serif;color:#fff;background:rgba(0,0,0,.6);transition:opacity .4s;';
const subtitleBox = document.createElement('div');
subtitleBox.style.cssText = 'position:fixed;pointer-events:none;z-index:99999;display:none;text-align:center;white-space:pre-line;'
  + 'font-family:system-ui,sans-serif;font-weight:600;color:#fff;line-height:1.25;'
  + 'text-shadow:0 0 3px #000,0 0 3px #000,1px 1px 2px #000,-1px -1px 2px #000;';
document.body.append(canvas, videoElement, label, subtitleBox);

// See-through UI: VS Code publishes every theme color as a --vscode-* CSS variable, and its parts,
// widgets and extension views paint their backgrounds with them. Each background variable is rewritten
// from the theme's own value: the shell's surfaces below are cleared, and everything drawn over them
// (menus, quick open, dropdowns, hovers, inputs, highlights) keeps its color at OVERLAY_PERCENT, so the
// video shows through. A widget or extension color VS Code adds later is covered without being listed.
const SURFACES = [
  'editor.background',
  'editorGutter.background',
  'editorPane.background',
  'minimap.background',
  'editorGroupHeader.tabsBackground',
  'editorGroupHeader.noTabsBackground',
  'tab.inactiveBackground',
  'tab.unfocusedInactiveBackground',
  'breadcrumb.background',
  'sideBar.background',
  'sideBarSectionHeader.background',
  'sideBarTitle.background',
  'activityBar.background',
  'panel.background',
  'terminal.background',
  'statusBar.background',
  'statusBar.noFolderBackground',
  'titleBar.activeBackground',
  'titleBar.inactiveBackground',
  'welcomePage.background',
];
const OVERLAY_PERCENT = 60;
// Colors chosen for the see-through look rather than derived: a light wash for the active tab, and
// light borders that keep the panes apart over a dark picture.
const FIXED_COLORS = {
  'tab.activeBackground': '#ffffff14',
  'tab.unfocusedActiveBackground': '#ffffff0a',
  'editorGroup.border': '#ffffff26',
  'sideBar.border': '#ffffff26',
  'panel.border': '#ffffff26',
  'activityBar.border': '#ffffff26',
  'statusBar.border': '#ffffff26',
  'titleBar.border': '#ffffff26',
  'tab.border': '#ffffff1a',
};
const variableOf = (key) => `--vscode-${key.replace(/\./g, '-')}`;
const SURFACE_VARIABLES = new Set(SURFACES.map(variableOf));
const FIXED_VARIABLES = Object.fromEntries(Object.entries(FIXED_COLORS).map(([key, value]) => [variableOf(key), value]));

// The overriding declarations for a theme's variables, given as [name, value] pairs.
function seeThroughDeclarations(variables) {
  const declarations = ['--modern-ui-shell-background: transparent !important;'];
  for (const name of SURFACE_VARIABLES) declarations.push(`${name}: transparent !important;`);
  for (const [name, value] of variables) {
    if (!/background/i.test(name) || SURFACE_VARIABLES.has(name) || name in FIXED_VARIABLES) continue;
    declarations.push(`${name}: color-mix(in srgb, ${value} ${OVERLAY_PERCENT}%, transparent) !important;`);
  }
  for (const [name, value] of Object.entries(FIXED_VARIABLES)) declarations.push(`${name}: ${value} !important;`);
  return declarations.join('');
}

// A few containers are painted by VS Code with the theme's color itself, not its variable, so they are
// cleared directly. All of them are parts of the shell layout.
const FIXED_BACKGROUNDS = [
  '.monaco-workbench',
  '.monaco-workbench .monaco-grid-view',
  '.monaco-workbench .part',
  '.monaco-workbench .part > .content',
  '.monaco-workbench .split-view-view',
  '.monaco-workbench .editor-group-container',
  '.monaco-workbench .editor-container',
  '.monaco-workbench .part.editor .title',
  '.monaco-workbench .part.editor .title .tabs-and-actions-container',
  '.monaco-workbench .part.editor .title .tab',
  '.monaco-workbench .part.editor .title .tab-fill',
  '.monaco-workbench .minimap',
  '.monaco-workbench .monaco-editor',
  '.monaco-workbench .monaco-editor .margin',
  '.monaco-workbench .monaco-editor-background',
  '.monaco-workbench .monaco-editor .inputarea.ime-input',
  '.monaco-workbench .xterm .xterm-viewport',
];
// Widgets VS Code paints with a theme color's value rather than its variable. Each is pointed back at
// its variable, which the see-through declarations have already rewritten.
const INLINE_PAINTS = {
  '.monaco-workbench .terminal.xterm': 'terminal.background',
  '.monaco-workbench .xterm .xterm-scrollable-element': 'terminal.background',
  '.monaco-workbench .notifications-center-header': 'notificationCenterHeader.background',
  '.monaco-workbench .notification-toast': 'notifications.background',
};
// VS Code paints tabs and the current line from the theme service (inline styles and
// theme rules, not variables), so they need their own !important rules.
// The minimap and the overview ruler (the strip under the scroll bar) paint the editor background
// into canvas pixels, so editorKeyFilter keys that color out.
const seeThroughRules = `${FIXED_BACKGROUNDS.join(',\n')} { background-color: transparent !important; }
${Object.entries(INLINE_PAINTS).map(([selector, key]) => `${selector} { background-color: var(${variableOf(key)}) !important; }`).join('\n')}
.monaco-workbench .part.editor .title .tab.active { background-color: #ffffff14 !important; }
.monaco-workbench .monaco-editor .view-overlays .current-line,
.monaco-workbench .monaco-editor .margin-view-overlays .current-line { background-color: #ffffff12 !important; }
.monaco-workbench .minimap canvas:not(.minimap-decorations-layer),
.monaco-workbench .monaco-editor .decorationsOverviewRuler { filter: url(#background-video-editor-key); }`;
const seeThroughStyle = document.createElement('style');
document.head.append(seeThroughStyle);

// The <style> VS Code writes the theme's variables into, and the [name, value] pairs in it.
function themeStyle() {
  for (const style of document.querySelectorAll('style')) {
    if (style !== seeThroughStyle && style.textContent.includes('--vscode-editor-background:')) return style;
  }
  return null;
}
const themeVariables = (text) => [...text.matchAll(/(--vscode-[\w-]+):\s*([^;}]+)/g)].map(([, name, value]) => [name, value.trim()]);

// The see-through stylesheet for the current theme. A theme change rewrites the theme's <style>,
// and themeObserver rebuilds this from it.
function seeThroughCss() {
  const theme = themeStyle();
  return `.monaco-workbench {${seeThroughDeclarations(theme ? themeVariables(theme.textContent) : [])}}\n${seeThroughRules}`;
}
let observedTheme = null;
const themeObserver = new MutationObserver(() => applyView());
function observeTheme() {
  const theme = themeStyle();
  if (!theme || theme === observedTheme) return;
  themeObserver.disconnect();
  themeObserver.observe(theme, { childList: true, characterData: true, subtree: true });
  observedTheme = theme;
}

// An SVG filter that turns pixels near the editor background's luminance transparent and
// keeps the rest (code shapes, error marks) opaque.
const SVG = 'http://www.w3.org/2000/svg';
const editorKeySvg = document.createElementNS(SVG, 'svg');
editorKeySvg.setAttribute('width', '0');
editorKeySvg.setAttribute('height', '0');
editorKeySvg.style.position = 'absolute';
const editorKeyFilter = document.createElementNS(SVG, 'filter');
editorKeyFilter.id = 'background-video-editor-key';
editorKeyFilter.setAttribute('color-interpolation-filters', 'sRGB');
const editorKeyMatrix = document.createElementNS(SVG, 'feColorMatrix');
editorKeyMatrix.setAttribute('type', 'matrix');
editorKeyFilter.append(editorKeyMatrix);
editorKeySvg.append(editorKeyFilter);
document.body.append(editorKeySvg);
let editorKeyColor = '';

// The theme's editor background, from the variables VS Code writes for the theme. The
// see-through rules override those variables, so the computed style can't be used.
function themeEditorBackground() {
  return /--vscode-editor-background:\s*([^;}]+)/.exec(themeStyle()?.textContent ?? '')?.[1].trim() ?? '';
}
const colorProbe = document.createElement('div');
function updateEditorKey() {
  const color = themeEditorBackground();
  if (!color || color === editorKeyColor) return;
  editorKeyColor = color;
  colorProbe.style.color = color;
  document.body.append(colorProbe);
  const channels = getComputedStyle(colorProbe).color.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
  colorProbe.remove();
  const luminance = (0.299 * channels[0] + 0.587 * channels[1] + 0.114 * channels[2]) / 255;
  const gain = 4 * (luminance < 0.5 ? 1 : -1);
  editorKeyMatrix.setAttribute('values', `1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  ${0.299 * gain} ${0.587 * gain} ${0.114 * gain} 0 ${-luminance * gain}`);
}

// Webviews (extension panes such as this one, Pokechi or VS Code Pokémon) get the theme as
// inline variables on their <html>. In code-server they are same-origin frames, so the page
// adopts the same overrides into each one, rebuilt when VS Code sends a new theme.
// Cross-origin webviews (VS Code Web) keep their colors.
const webviewSheets = new WeakMap();
function webviewDocuments() {
  const documents = [];
  for (const host of document.querySelectorAll('iframe.webview')) {
    try {
      for (const content of host.contentDocument?.querySelectorAll('iframe') ?? []) {
        if (content.contentDocument?.documentElement) documents.push(content.contentDocument);
      }
    } catch {
      // Cross-origin webview.
    }
  }
  return documents;
}
function applyWebviewSeeThrough(enabled) {
  for (const content of webviewDocuments()) {
    const root = content.documentElement;
    let entry = webviewSheets.get(content);
    if (!entry) {
      entry = { sheet: new content.defaultView.CSSStyleSheet(), theme: null };
      webviewSheets.set(content, entry);
    }
    const theme = root.getAttribute('style') ?? '';
    if (enabled && entry.theme !== theme) {
      entry.theme = theme;
      const variables = [...root.style].filter((name) => name.startsWith('--vscode-')).map((name) => [name, root.style.getPropertyValue(name)]);
      entry.sheet.replaceSync(`html {${seeThroughDeclarations(variables)}}\nhtml, body { background-color: transparent !important; }`);
    }
    const adopted = content.adoptedStyleSheets.includes(entry.sheet);
    if (enabled && !adopted) content.adoptedStyleSheets = [...content.adoptedStyleSheets, entry.sheet];
    if (!enabled && adopted) content.adoptedStyleSheets = content.adoptedStyleSheets.filter((existing) => existing !== entry.sheet);
  }
}

// Safari keeps an AudioContext suspended until a user gesture in the page, so the
// first click or key press anywhere in the editor starts playback.
const audioContext = new AudioContext();
const gainNode = audioContext.createGain();
gainNode.connect(audioContext.destination);
const unlockAudio = () => { if (audioContext.state !== 'running') audioContext.resume(); };
window.addEventListener('pointerdown', unlockAudio, true);
window.addEventListener('keydown', unlockAudio, true);
audioContext.addEventListener('statechange', () => { syncPlayback(); sendStatus(); });

// How the page shows the video: the shared backgroundVideo.* settings, which the pane passes on.
// The last ones seen are kept in localStorage, so a reload looks right before the pane has loaded.
const DISPLAY_KEY = 'background-video:display';
const DISPLAY_FIELDS = ['opacity', 'fit', 'area', 'layer', 'volume', 'subtitleLayer'];
const view = { opacity: 0.4, fit: 'cover', area: 'fullscreen', layer: 'behind', volume: 1, subtitleLayer: 'video' };
let shortcuts = { togglePlay: 'Ctrl+Alt+P', skipForward: 'Ctrl+Alt+.', skipBack: 'Ctrl+Alt+,' };
try {
  const cached = JSON.parse(localStorage.getItem(DISPLAY_KEY) ?? '{}');
  for (const key of DISPLAY_FIELDS) if (cached[key] !== undefined) view[key] = cached[key];
  if (cached.shortcuts) shortcuts = cached.shortcuts;
} catch {
  // Keep the defaults.
}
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

// "over" draws the video above the UI at partial opacity, which works with any theme.
// "behind" draws it under the UI, for when the extension has made the theme's backgrounds transparent.
function applyView() {
  const behind = view.layer === 'behind' && Boolean(player);
  for (const surface of surfaces) {
    surface.style.opacity = String(view.opacity);
    surface.style.objectFit = view.fit;
    surface.style.zIndex = behind ? '-1' : '99998';
  }
  document.body.style.background = behind ? '#000' : '';
  // Rewriting the stylesheet restyles the whole workbench, so only do it when it changes.
  if (behind) observeTheme();
  const css = behind ? seeThroughCss() : '';
  if (seeThroughStyle.textContent !== css) seeThroughStyle.textContent = css;
  applyWebviewSeeThrough(behind);
  if (behind) updateEditorKey();
  // "video" paints subtitles in the video's layer at its opacity; "top" keeps them solid above the code.
  const withVideo = view.subtitleLayer === 'video';
  subtitleBox.style.zIndex = withVideo ? activeSurface().style.zIndex : '99999';
  subtitleBox.style.opacity = withVideo ? String(view.opacity) : '1';
  gainNode.gain.value = view.volume;
  layout();
}

function showSubtitles() {
  const text = player && subtitleTrack ? subtitleTrack.text(player.time()) : '';
  if (subtitleBox.textContent === text) return;
  subtitleBox.textContent = text;
  subtitleBox.style.display = text ? 'block' : 'none';
}
setInterval(() => { if (subtitleTrack || subtitleBox.textContent) showSubtitles(); }, 100);

// The editor part or the whole window, in CSS pixels.
function areaRect() {
  const area = view.area === 'editor' ? document.querySelector('.monaco-workbench .part.editor') : null;
  return area ? area.getBoundingClientRect() : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
}

// Use WebCodecs and the canvas whenever the browser can decode the video, and a <video>
// only as the fallback. In Safari's native window fullscreen, a playing <video> makes macOS
// pace the whole window to the film (24 fps), so scrolling the editor stutters.
const preferFrameDecoder = () => typeof VideoDecoder === 'function';

// Positions the picture over the editor part or the whole window, and the label in that area's corner.
// Styles are only written when the area moved, so an unchanged layout costs no restyle.
let laidOut = '';
function layout() {
  const rect = areaRect();
  const key = `${rect.left},${rect.top},${rect.width},${rect.height}`;
  if (key === laidOut) return;
  laidOut = key;
  // Resizing the canvas clears it, so the current frame is decoded again.
  if (player?.usesCanvas && sizeCanvas(player)) player.resyncVideo();
  for (const surface of surfaces) Object.assign(surface.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  Object.assign(label.style, { right: `${window.innerWidth - rect.left - rect.width + 12}px`, bottom: `${window.innerHeight - rect.top - rect.height + 12}px` });
  Object.assign(subtitleBox.style, {
    left: `${rect.left + rect.width * 0.1}px`,
    width: `${rect.width * 0.8}px`,
    bottom: `${window.innerHeight - rect.top - rect.height + rect.height * 0.06}px`,
    fontSize: `${Math.min(44, Math.max(16, rect.height * 0.042))}px`,
  });
}
// The editor part changes size without a window resize (side bar, panel), so it is observed too.
const resizeObserver = new ResizeObserver(() => layout());
resizeObserver.observe(document.documentElement);
let observedEditor = null;
// Webviews and the minimap come and go as panes and editors open, so they are checked every
// 2 s while a video is behind the UI. A theme change arrives through themeObserver.
setInterval(() => {
  const editor = document.querySelector('.monaco-workbench .part.editor');
  if (editor && editor !== observedEditor) {
    if (observedEditor) resizeObserver.unobserve(observedEditor);
    resizeObserver.observe(editor);
    observedEditor = editor;
  }
  if (view.layer !== 'behind' || !player) return;
  applyWebviewSeeThrough(true);
}, 2000);

async function ensureDecoder(track) {
  const loader = extensionDecoders[track.codec];
  if (!loader || registeredDecoders.has(track.codec)) return;
  await loader();
  registeredDecoders.add(track.codec);
}

// fetch() can't take credentials in the URL, so https://user:password@host/path becomes a Basic header.
// Library files come with theirs from the extension, which keeps the password out of settings.
function splitCredentials(url, authorization) {
  const parsed = new URL(url);
  if (parsed.username) {
    authorization = `Basic ${btoa(`${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`)}`;
    parsed.username = parsed.password = '';
  }
  return { href: parsed.href, authorization };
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
  for (const surface of surfaces) surface.style.display = 'none';
  applyView();
  loading = Boolean(url);
  sendStatus();
  if (!url) return;

  function fail(caught) {
    if (!current()) return;
    controller.abort();
    player = null;
    loading = false;
    for (const surface of surfaces) surface.style.display = 'none';
    applyView();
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
    const request = splitCredentials(url, authorization);
    loadSubtitles(request, current);
    const { ALL_FORMATS, Input, UrlSource } = await loadMedia();
    signal.throwIfAborted();
    const headers = request.authorization ? { headers: { Authorization: request.authorization } } : {};
    const input = new Input({ formats: ALL_FORMATS, source: new UrlSource(request.href, { requestInit: headers, maxCacheSize: CACHE_BYTES, parallelism: 2 }) });
    signal.addEventListener('abort', () => input.dispose(), { once: true });
    const videoTrack = await input.getPrimaryVideoTrack();
    signal.throwIfAborted();
    if (!videoTrack) throw new Error('the file has no video track');
    let nativeType = await nativeMimeType(videoTrack);
    signal.throwIfAborted();
    if (preferFrameDecoder() || !nativeType) {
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
    const created = await createPlayer(input, videoTrack, audioTracks, nativeType, signal, fail);
    if (!current()) return created.dispose();
    player = created;
    activeSurface().style.display = 'block';
    applyView();
    const saved = Number(localStorage.getItem(positionKey(url)));
    if (saved > 0 && saved < player.duration - 5) await player.seekTo(saved);
    if (!current()) return;
    syncPlayback();
    showTime(audioContext.state === 'running' ? '' : 'Click in the editor to start · ');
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
async function loadSubtitles(request, current) {
  let found = null;
  try {
    found = await openSubtitles(request.href, request.authorization);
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
  if (session.subtitle < 0) {
    if (!quiet) showLabel('Subtitles off');
    return;
  }
  const url = session.url;
  try {
    const track = await subtitles.selectTrack(session.subtitle);
    if (url !== session.url) return;
    subtitleTrack = track;
    if (!quiet) showLabel(`Subtitles: ${track.label}`);
  } catch (caught) {
    console.error('background-video: subtitles', caught);
    showLabel(`Subtitles: ${caught?.message ?? caught}`, 6000);
  }
}

// Plays when wanted and the AudioContext is running; otherwise pauses.
function syncPlayback() {
  if (!player) return;
  const shouldPlay = !session.paused && audioContext.state === 'running' && !player.ended;
  if (shouldPlay && !player.playing) player.play();
  if (!shouldPlay && player.playing) player.pause();
}

function setPaused(paused) {
  session.paused = paused;
  saveSession();
  syncPlayback();
  showTime(paused ? 'Paused · ' : '');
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
  if (type === 'skip') { await player.seekTo(player.time() + value); showTime(); }
  if (type === 'seek') { await player.seekTo(value); showTime(); }
  if (type === 'audioTrack') showLabel(player.setAudioTrack(value));
  if (type === 'nextAudioTrack') showLabel(player.setAudioTrack(player.audioIndex + 1));
  if (type === 'subtitleTrack') await selectSubtitle(Number(value));
}

// The saved settings, sent by the pane when it loads and whenever they change, and the
// pane's own controls. A change is saved to localStorage, and the storage event passes it
// to the other windows' pages: VS Code doesn't tell an open window about another window's
// settings change.
const currentDisplay = () => ({ ...Object.fromEntries(DISPLAY_FIELDS.map((key) => [key, view[key]])), shortcuts });
function applyDisplay(display, save = true) {
  let changed = false;
  for (const key of DISPLAY_FIELDS) {
    if (display[key] !== undefined && display[key] !== view[key]) {
      view[key] = display[key];
      changed = true;
    }
  }
  if (display.shortcuts && JSON.stringify(display.shortcuts) !== JSON.stringify(shortcuts)) {
    shortcuts = display.shortcuts;
    changed = true;
  }
  if (!changed) return;
  if (save) localStorage.setItem(DISPLAY_KEY, JSON.stringify(currentDisplay()));
  applyView();
  sendStatus();
}
window.addEventListener('storage', (event) => {
  if (event.key !== DISPLAY_KEY || !event.newValue) return;
  try {
    applyDisplay(JSON.parse(event.newValue), false);
  } catch {
    // Ignore a malformed value.
  }
});

// The side pane is a webview: a cross-origin frame inside this page. It sends
// controls with postMessage, and this page answers each pane with its status.
// Each pane maps to the origin it wrote from and when it was last heard.
const panes = new Map();
const PANE_TIMEOUT_MS = 6000;
const EXTENSION_ID = 'nyc-design.background-video';

// The workbench gives each webview host iframe a URL with ?extensionId=..., which no webview
// can change. A message counts only if it comes from a frame inside one of our host iframes.
// event.source.parent can't be used: VS Code sets window.parent = window inside the pane.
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
    if (!host) continue;
    if (host === source) return true;
    try {
      for (let index = 0; index < host.length; index += 1) if (host[index] === source) return true;
    } catch {
      // Skip a host frame that can't be read.
    }
  }
  return false;
}
function sendStatus() {
  const status = {
    source: 'background-video-page',
    url: withoutCredentials(session.url),
    loading,
    error,
    paused: session.paused,
    playing: Boolean(player?.playing),
    buffering: Boolean(player?.buffering),
    audioUnlocked: audioContext.state === 'running',
    time: player ? player.time() : 0,
    duration: player ? player.duration : 0,
    tracks: player ? player.audioTrackLabels : [],
    audioIndex: player ? player.audioIndex : 0,
    subtitles: subtitles ? subtitles.tracks : [],
    subtitleIndex: session.subtitle,
    display: currentDisplay(),
  };
  for (const [pane, { origin, lastSeen }] of panes) {
    if (Date.now() - lastSeen > PANE_TIMEOUT_MS) panes.delete(pane);
    else pane.postMessage(status, origin);
  }
}
// Twice a second while playing, for the pane's clock; otherwise a heartbeat every 2 s.
let statusTicks = 0;
setInterval(() => {
  statusTicks += 1;
  if (player?.playing || statusTicks % 4 === 0) sendStatus();
}, 500);
window.addEventListener('message', async (event) => {
  const message = event.data;
  if (message?.source !== 'background-video-pane' || !event.source || !isOwnPane(event.source)) return;
  panes.set(event.source, { origin: event.origin, lastSeen: Date.now() });
  const { action, value } = message;
  if (['opacity', 'fit', 'area', 'volume', 'subtitleLayer'].includes(action)) applyDisplay({ [action]: value });
  if (action === 'seeThrough') applyDisplay({ layer: value ? 'behind' : 'over' });
  if (action === 'stats') statsVisible = Boolean(value);

  if (action === 'display' && value) applyDisplay(value);
  await runCommand(action, value);
  sendStatus();
});

// Shortcuts are handled here rather than as VS Code keybindings, so they reach only this
// window's player. They match event.code, the physical key: on a Mac, Ctrl+Alt+P types "π".
const KEY_CODES = { '.': 'Period', ',': 'Comma', '/': 'Slash', ';': 'Semicolon', "'": 'Quote', '[': 'BracketLeft', ']': 'BracketRight', '-': 'Minus', '=': 'Equal', '`': 'Backquote', space: 'Space', left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown' };
function matchesShortcut(event, shortcut) {
  const parts = String(shortcut).toLowerCase().split('+').map((part) => part.trim());
  const key = parts.pop();
  const code = /^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : /^[0-9]$/.test(key) ? `Digit${key}` : KEY_CODES[key] ?? key;
  return event.code.toLowerCase() === code.toLowerCase()
    && event.ctrlKey === parts.includes('ctrl')
    && event.altKey === (parts.includes('alt') || parts.includes('option'))
    && event.shiftKey === parts.includes('shift')
    && event.metaKey === (parts.includes('cmd') || parts.includes('meta'));
}
const SHORTCUT_COMMANDS = { togglePlay: ['togglePlay'], skipForward: ['skip', 30], skipBack: ['skip', -10] };
window.addEventListener('keydown', (event) => {
  if (!player) return;
  for (const [name, [type, value]] of Object.entries(SHORTCUT_COMMANDS)) {
    if (!shortcuts[name] || !matchesShortcut(event, shortcuts[name])) continue;
    event.preventDefault();
    event.stopImmediatePropagation();
    runCommand(type, value).then(sendStatus);
    return;
  }
}, true);

const savePosition = () => {
  if (player && session.url) localStorage.setItem(positionKey(session.url), String(player.time()));
};
setInterval(() => { if (player?.playing) savePosition(); }, SAVE_POSITION_MS);
window.addEventListener('pagehide', savePosition);
// requestAnimationFrame stops in a hidden tab while audio keeps going, so redraw from the current time on return.
document.addEventListener('visibilitychange', () => { if (!document.hidden) player?.resyncVideo(); });

// Playback runs on three loops, so a slow network read or decode doesn't stall the picture:
// - read-ahead walks the video packets up to READ_AHEAD_SECONDS ahead of the playhead, which keeps
//   UrlSource's download running into its cache (each new range request costs a fresh round trip);
// - the frame producer keeps a few decoded frames queued (VideoSampleSink);
// - render (requestAnimationFrame) draws the frame due at the next screen refresh, then closes it.
// Audio is decoded about a second ahead and scheduled on the AudioContext, whose clock leads.
// The clock only runs while decoded audio covers it (see followAudio).
// The byte cap bounds memory: UrlSource's cache (CACHE_BYTES) must hold the read-ahead plus what's
// being decoded, e.g. 30 s of a 24 Mbit/s 4K file is about 90 MB.
const READ_AHEAD_SECONDS = 30;
const READ_AHEAD_BYTES = 96 * 2 ** 20;
const CACHE_BYTES = 128 * 2 ** 20;
// Starting, or running dry, waits until this much sound is decoded.
const AUDIO_START_SECONDS = 0.5;
// 4K frames hold scarce hardware decoder surfaces, so fewer are queued.
const queueSizeFor = (track) => (track.displayWidth * track.displayHeight > 2.5e6 ? 3 : 6);
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

// The AudioContext time being heard at a performance.now() moment. Safari's currentTime moves in
// coarse steps, so the offset between the two clocks is smoothed, and reset when it jumps.
let clockOffset = null;
function contextTimeAt(performanceNow) {
  const stamp = audioContext.getOutputTimestamp?.();
  const raw = stamp?.performanceTime > 0
    ? stamp.contextTime - stamp.performanceTime / 1000
    : audioContext.currentTime - performance.now() / 1000;
  clockOffset = clockOffset === null || Math.abs(raw - clockOffset) > 0.05 ? raw : clockOffset + 0.05 * (raw - clockOffset);
  return clockOffset + performanceNow / 1000;
}

// Counters for the stats overlay, reset each second it's shown.
const stats = { dropped: 0, starved: 0, longestStarve: 0, maxFrameGap: 0, drawTime: 0, draws: 0 };
let statsVisible = false;

// nativeType is the MSE MIME type when the video plays through the <video> element, else null.
async function createPlayer(input, videoTrack, audioTracks, nativeType, signal, fail) {
  const { AudioBufferSink, EncodedPacketSink, VideoSampleSink } = media;
  const duration = await input.computeDuration();
  signal.throwIfAborted();
  const videoSink = new VideoSampleSink(videoTrack);
  const packetSink = new EncodedPacketSink(videoTrack);
  const queueSize = queueSizeFor(videoTrack);
  const frameInterval = 1 / 60;
  let audioIndex = 0;
  let audioSink = audioTracks.length ? new AudioBufferSink(audioTracks[0]) : null;

  // generation changes on every seek; loops from an older generation stop and close what they hold.
  // playing is what the viewer asked for; clockRunning is whether media time advances.
  const playback = { playing: false, clockRunning: false, ended: false, startTime: 0, timeAtStart: 0, generation: 0, disposed: false };
  let frames = [];
  let wakeProducer = null;
  let producerDone = false;
  let readAhead = { seconds: 0, bytes: 0 };
  let starvedSince = 0;
  let lastRender = 0;
  // Decoded audio waiting to play, as { buffer, timestamp, node }. Pausing stops the
  // nodes but keeps the buffers and the iterator, so resuming is instant.
  let audioIterator = null;
  let audioQueue = [];
  let audioEnded = false;

  const time = () => (playback.clockRunning ? audioContext.currentTime - playback.startTime + playback.timeAtStart : playback.timeAtStart);
  // The media time on screen at a performance.now() moment, following the audio being heard.
  const mediaTimeAt = (performanceNow) => (playback.clockRunning ? contextTimeAt(performanceNow) - playback.startTime + playback.timeAtStart : playback.timeAtStart);
  if (nativeType) replaceVideoElement();
  const native = nativeType && await createNativeVideo({
    media,
    element: videoElement,
    videoTrack,
    mimeType: nativeType,
    duration,
    clock: { get playing() { return playback.clockRunning; }, heardTime: () => mediaTimeAt(performance.now()) },
    signal,
    onError: fail,
  });

  async function runProducer(generation, start) {
    let iterator;
    try {
      iterator = videoSink.samples(start);
      for await (const sample of iterator) {
        if (generation !== playback.generation || playback.disposed) {
          sample.close();
          return;
        }
        frames.push(sample);
        while (frames.length >= queueSize && generation === playback.generation && !playback.disposed) {
          await new Promise((resolve) => {
            wakeProducer = resolve;
            setTimeout(resolve, 100);
          });
        }
      }
      if (generation === playback.generation) producerDone = true;
    } catch (error) {
      if (!playback.disposed && generation === playback.generation) fail(error);
    } finally {
      try { await iterator?.return(); } catch (caught) {
        if (!playback.disposed && generation === playback.generation) fail(caught);
      }
    }
  }

  async function runReadAhead(generation, start) {
    try {
      let packet = (await packetSink.getKeyPacket(start)) ?? (await packetSink.getFirstPacket());
      // Sizes of the packets between the playhead and the read position, as [timestamp, bytes].
      const pending = [];
      let pendingBytes = 0;
      while (packet && generation === playback.generation && !playback.disposed) {
        const now = time();
        while (pending.length && pending[0][0] < now) pendingBytes -= pending.shift()[1];
        readAhead = { seconds: Math.max(0, packet.timestamp - now), bytes: pendingBytes };
        if (packet.timestamp - now > READ_AHEAD_SECONDS || pendingBytes > READ_AHEAD_BYTES) {
          await sleep(250);
          continue;
        }
        pending.push([packet.timestamp, packet.byteLength]);
        pendingBytes += packet.byteLength;
        packet = await packetSink.getNextPacket(packet);
      }
    } catch (error) {
      if (!playback.disposed) console.error('background-video: read-ahead', error);
    }
  }

  // Starts decoding and reading from timeAtStart, dropping everything queued for the old position.
  function restartVideo() {
    if (native) return native.seek(playback.timeAtStart);
    const generation = ++playback.generation;
    for (const frame of frames) frame.close();
    frames = [];
    producerDone = false;
    wakeProducer?.();
    runProducer(generation, playback.timeAtStart);
    runReadAhead(generation, playback.timeAtStart);
  }

  function scheduleBuffer(entry) {
    const startAt = playback.startTime + entry.timestamp - playback.timeAtStart;
    const offset = Math.max(0, audioContext.currentTime - startAt);
    if (offset >= entry.buffer.duration) return;
    const node = audioContext.createBufferSource();
    node.buffer = entry.buffer;
    node.connect(gainNode);
    node.start(Math.max(startAt, audioContext.currentTime), offset);
    entry.node = node;
  }

  function dropPlayedAudio() {
    const now = time();
    audioQueue = audioQueue.filter((entry) => entry.timestamp + entry.buffer.duration > now);
  }

  async function runAudio(iterator) {
    try {
      for await (const { buffer, timestamp } of iterator) {
        if (iterator !== audioIterator || playback.disposed) return;
        const entry = { buffer, timestamp, node: null };
        audioQueue.push(entry);
        if (playback.clockRunning) scheduleBuffer(entry);
        else followAudio();
        // Stay about a second ahead of the clock, and hold while paused.
        while (iterator === audioIterator && (!playback.playing || timestamp - time() >= 1)) {
          await sleep(50);
        }
        dropPlayedAudio();
      }
      if (iterator === audioIterator) {
        audioEnded = true;
        followAudio();
      }
    } catch (error) {
      if (playback.disposed || iterator !== audioIterator) return;
      // A failed read (e.g. a dropped connection) would otherwise leave the film silent until the next seek.
      console.error('background-video: audio, restarting', error);
      showLabel(`Background video: audio failed (${error?.message ?? error}), retrying`, 5000);
      await sleep(1000);
      if (iterator !== audioIterator || playback.disposed) return;
      resetAudio();
      if (playback.playing) {
        audioIterator = contiguousBuffers(audioSink.buffers(time()));
        runAudio(audioIterator);
      }
    }
  }

  function silenceAudio() {
    for (const entry of audioQueue) {
      entry.node?.stop();
      entry.node = null;
    }
  }

  // A seek or a track change needs audio from a new position, so the decoded queue is dropped.
  function resetAudio() {
    audioIterator?.return().catch(() => {});
    audioIterator = null;
    silenceAudio();
    audioQueue = [];
    audioEnded = false;
  }

  // Audio is the clock, so the clock waits for decoded sound instead of running on without it.
  // Otherwise a slow read (e.g. a Blu-ray remux over a link barely faster than its bitrate)
  // leaves every audio buffer arriving after its time: it is dropped, and the film plays silent.
  const audioAhead = () => {
    const last = audioQueue.at(-1);
    return last ? last.timestamp + last.buffer.duration - time() : 0;
  };
  function startClock() {
    playback.startTime = audioContext.currentTime;
    playback.clockRunning = true;
    for (const entry of audioQueue) scheduleBuffer(entry);
    native?.play();
  }
  function stopClock() {
    playback.timeAtStart = time();
    playback.clockRunning = false;
    silenceAudio();
    native?.pause();
  }
  function followAudio() {
    if (!playback.playing || playback.disposed) return;
    const needsAudio = Boolean(audioSink) && !audioEnded;
    if (!playback.clockRunning && (!needsAudio || audioAhead() >= AUDIO_START_SECONDS)) startClock();
    else if (playback.clockRunning && needsAudio && audioAhead() <= 0) stopClock();
  }
  // runAudio can sit in a slow read, so running dry is also checked on a timer.
  const followTimer = setInterval(followAudio, 100);

  // Draws the latest frame due by the next screen refresh. Frames passed over are counted as dropped;
  // an empty queue while playing counts as starved (the decoder or the network is behind).
  function render(now) {
    if (playback.disposed) return;
    if (lastRender && playback.clockRunning) stats.maxFrameGap = Math.max(stats.maxFrameGap, now - lastRender);
    lastRender = now;
    const target = mediaTimeAt(now) + (playback.clockRunning ? frameInterval : 0);
    if (playback.clockRunning && target >= duration && producerDone && !frames.length) {
      api.pause();
      playback.ended = true;
      showLabel('Finished');
    }
    let chosen = null;
    // A quarter-frame of tolerance keeps a frame that is due right at the refresh from flickering a frame late.
    while (frames.length && frames[0].timestamp <= target + frameInterval / 4) {
      if (chosen) {
        chosen.close();
        if (playback.clockRunning) stats.dropped += 1;
      }
      chosen = frames.shift();
    }
    if (chosen) {
      const started = performance.now();
      chosen.draw(drawingContext, 0, 0, canvas.width, canvas.height);
      stats.drawTime += performance.now() - started;
      stats.draws += 1;
      chosen.close();
      wakeProducer?.();
      if (starvedSince) {
        stats.longestStarve = Math.max(stats.longestStarve, now - starvedSince);
        starvedSince = 0;
      }
    } else if (playback.clockRunning && !frames.length && !producerDone && !starvedSince) {
      starvedSince = now;
      stats.starved += 1;
    }
    requestAnimationFrame(render);
  }

  const api = {
    duration,
    time,
    get playing() { return playback.playing; },
    get buffering() { return playback.playing && !playback.clockRunning; },
    get ended() { return playback.ended; },
    usesCanvas: !native,
    get statsLine() {
      const drawAverage = stats.draws ? stats.drawTime / stats.draws : 0;
      const videoLine = native ? native.statsLine : `canvas · decoded ahead ${frames.length}/${queueSize}`
        + ` · downloaded ahead ${readAhead.seconds.toFixed(1)} s (${(readAhead.bytes / 2 ** 20).toFixed(0)} MB)`
        + `\ndropped ${stats.dropped} · starved ${stats.starved} (longest ${Math.round(stats.longestStarve)} ms)`
        + ` · longest gap between frames ${Math.round(stats.maxFrameGap)} ms · draw ${drawAverage.toFixed(1)} ms`;
      return `${videoTrack.codec} ${videoTrack.displayWidth}×${videoTrack.displayHeight} · ${videoLine}`
        + `\naudio ${audioTracks[audioIndex]?.codec ?? 'none'} · ${audioQueue.length} buffers queued · output latency ${Math.round((audioContext.outputLatency ?? audioContext.baseLatency ?? 0) * 1000)} ms`;
    },
    play() {
      playback.playing = true;
      if (audioSink && !audioIterator) {
        audioIterator = contiguousBuffers(audioSink.buffers(playback.timeAtStart));
        runAudio(audioIterator);
      }
      dropPlayedAudio();
      followAudio();
    },
    pause() {
      if (playback.clockRunning) stopClock();
      playback.playing = false;
    },
    async seekTo(seconds) {
      if (playback.playing) api.pause();
      resetAudio();
      playback.timeAtStart = Math.min(Math.max(0, seconds), duration);
      playback.ended = false;
      restartVideo();
      savePosition();
      syncPlayback();
    },
    // Redraws from the current time, e.g. after the tab was hidden (requestAnimationFrame stops) or the canvas was resized.
    resyncVideo() {
      if (native) return;
      if (playback.clockRunning) {
        playback.timeAtStart = time();
        playback.startTime = audioContext.currentTime;
      }
      restartVideo();
    },
    videoWidth: videoTrack.displayWidth,
    videoHeight: videoTrack.displayHeight,
    get audioIndex() { return audioIndex; },
    audioTrackLabels: audioTracks.map((track, index) => `${index + 1}. ${track.codec} ${track.numberOfChannels}ch ${track.languageCode ?? ''}`.trim()),
    setAudioTrack(index) {
      if (!audioTracks.length) return 'No playable audio track';
      const wasPlaying = playback.playing;
      if (wasPlaying) api.pause();
      resetAudio();
      audioIndex = ((index % audioTracks.length) + audioTracks.length) % audioTracks.length;
      audioSink = new AudioBufferSink(audioTracks[audioIndex]);
      if (wasPlaying) api.play();
      return `Audio ${api.audioTrackLabels[audioIndex]}`;
    },
    dispose() {
      if (playback.disposed) return;
      playback.disposed = true;
      api.pause();
      resetAudio();
      playback.generation += 1;
      for (const frame of frames) frame.close();
      frames = [];
      wakeProducer?.();
      native?.dispose();
      clearInterval(endTimer);
      clearInterval(followTimer);
    },
  };

  // The canvas path notices the end in render; the native path checks twice a second.
  const endTimer = native && setInterval(() => {
    if (playback.clockRunning && time() >= duration - 0.05) {
      api.pause();
      playback.ended = true;
      showLabel('Finished');
    }
  }, 500);
  signal.addEventListener('abort', api.dispose, { once: true });
  if (signal.aborted) { api.dispose(); signal.throwIfAborted(); }
  if (native) native.start(playback.timeAtStart);
  else {
    sizeCanvas(api);
    restartVideo();
    requestAnimationFrame(render);
  }
  return api;
}

// The canvas is only as large as its area on screen in device pixels (never larger than the video),
// keeping the aspect ratio. A 4K frame drawn into a 3024-pixel-wide MacBook window needs 40% fewer
// pixels, which saves both memory and drawing time.
function sizeCanvas(target) {
  const rect = areaRect();
  const coverScale = Math.max(rect.width / target.videoWidth, rect.height / target.videoHeight);
  const containScale = Math.min(rect.width / target.videoWidth, rect.height / target.videoHeight);
  const scale = Math.min(1, (view.fit === 'cover' ? coverScale : containScale) * window.devicePixelRatio) || 1;
  const width = Math.round(target.videoWidth * scale);
  const height = Math.round(target.videoHeight * scale);
  if (canvas.width === width && canvas.height === height) return false;
  canvas.width = width;
  canvas.height = height;
  return true;
}

// The stats overlay sits in the area's top-left corner, for diagnosing stutter.
const statsBox = document.createElement('div');
statsBox.style.cssText = 'position:fixed;pointer-events:none;z-index:99999;display:none;padding:6px 8px;border-radius:4px;white-space:pre;'
  + 'font:11px ui-monospace,monospace;color:#fff;background:rgba(0,0,0,.7);';
document.body.append(statsBox);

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
for (const type of ['keydown', 'wheel', 'pointerdown']) {
  window.addEventListener(type, (event) => { if (pageFrames.running && !pageFrames.pendingInput) pageFrames.pendingInput = event.timeStamp; }, { capture: true, passive: true });
}

setInterval(() => {
  statsBox.style.display = statsVisible && player ? 'block' : 'none';
  if (!statsVisible || !player) return;
  const rect = activeSurface().getBoundingClientRect();
  Object.assign(statsBox.style, { left: `${rect.left + 12}px`, top: `${rect.top + 40}px` });
  const now = performance.now();
  const cadence = pageFrames.start ? Math.round(pageFrames.count * 1000 / (now - pageFrames.start)) : '…';
  statsBox.textContent = `${player.statsLine}\npage ${cadence} callbacks/s · input→callback ${Math.round(pageFrames.worstInput)} ms`;
  if (!pageFrames.running) { pageFrames.running = true; requestAnimationFrame(countPageFrame); }
  Object.assign(pageFrames, { count: 0, start: now, worstInput: 0 });
  Object.assign(stats, { dropped: 0, starved: 0, longestStarve: 0, maxFrameGap: 0, drawTime: 0, draws: 0 });
}, 1000);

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
