// Runs in the workbench page. Demuxes the video with mediabunny over HTTP range
// requests, decodes it with WebCodecs and draws it to a canvas, with audio through
// Web Audio. No <video> element is used, so the page's `media-src 'self'` CSP
// does not apply, and Safari can play MKV.
import { ALL_FORMATS, AudioBufferSink, CanvasSink, Input, UrlSource } from 'mediabunny';

const stateUrl = new URL('state.json', import.meta.url).href;
const POLL_MS = 500;
const SAVE_POSITION_MS = 5000;

// Safari's WebCodecs has no decoder for these, so mediabunny's libavcodec
// (WebAssembly) extensions load on demand, only when a file's audio needs one.
const extensionDecoders = {
  ac3: () => import('@mediabunny/ac3').then((module) => module.registerAc3Decoder()),
  eac3: () => import('@mediabunny/ac3').then((module) => module.registerAc3Decoder()),
  dts: () => import('@mediabunny/dts').then((module) => module.registerDtsDecoder()),
  truehd: () => import('@mediabunny/truehd').then((module) => module.registerTrueHdDecoder()),
};
const registeredDecoders = new Set();

const formatTime = (seconds) => {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = String(Math.floor((whole % 3600) / 60)).padStart(hours ? 2 : 1, '0');
  return `${hours ? `${hours}:` : ''}${minutes}:${String(whole % 60).padStart(2, '0')}`;
};
const positionKey = (url) => `background-video:position:${url}`;

const canvas = document.createElement('canvas');
canvas.style.cssText = 'position:fixed;pointer-events:none;display:none;object-fit:cover;';
const drawingContext = canvas.getContext('2d');
const label = document.createElement('div');
label.style.cssText = 'position:fixed;pointer-events:none;z-index:99999;display:none;padding:4px 8px;border-radius:4px;'
  + 'font:12px system-ui,sans-serif;color:#fff;background:rgba(0,0,0,.6);transition:opacity .4s;';
document.body.append(canvas, label);

// See-through UI: with the video behind the UI, the theme's background colors are
// made transparent by overriding their CSS variables, and the few containers that
// paint a fixed color are cleared too. Borders keep the panes apart; syntax colors
// and menus, dialogs and hovers keep the theme's colors.
const CLEAR = 'transparent';
const SEE_THROUGH_COLORS = {
  'editor.background': CLEAR,
  'editorGutter.background': CLEAR,
  'editorPane.background': CLEAR,
  'minimap.background': CLEAR,
  'editorGroupHeader.tabsBackground': CLEAR,
  'editorGroupHeader.noTabsBackground': CLEAR,
  'tab.activeBackground': '#ffffff14',
  'tab.inactiveBackground': CLEAR,
  'tab.unfocusedActiveBackground': '#ffffff0a',
  'tab.unfocusedInactiveBackground': CLEAR,
  'breadcrumb.background': CLEAR,
  'editorStickyScroll.background': '#00000099',
  'sideBar.background': CLEAR,
  'sideBarSectionHeader.background': CLEAR,
  'sideBarTitle.background': CLEAR,
  'sideBarStickyScroll.background': '#00000099',
  'activityBar.background': CLEAR,
  'panel.background': CLEAR,
  'panelStickyScroll.background': '#00000099',
  'terminal.background': CLEAR,
  'statusBar.background': CLEAR,
  'statusBar.noFolderBackground': CLEAR,
  'titleBar.activeBackground': CLEAR,
  'titleBar.inactiveBackground': CLEAR,
  'welcomePage.background': CLEAR,
  'editorGroup.border': '#ffffff26',
  'sideBar.border': '#ffffff26',
  'panel.border': '#ffffff26',
  'activityBar.border': '#ffffff26',
  'statusBar.border': '#ffffff26',
  'titleBar.border': '#ffffff26',
  'tab.border': '#ffffff1a',
};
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
// VS Code paints tabs and the current line from the theme service (inline styles and
// theme rules, not variables), so they need their own !important rules.
// The minimap draws its background into canvas pixels, so minimapKeyFilter keys it out.
const seeThroughCss = `.monaco-workbench {--modern-ui-shell-background: transparent !important;${Object.entries(SEE_THROUGH_COLORS)
  .map(([key, value]) => `--vscode-${key.replace('.', '-')}: ${value} !important;`).join('')}}
${FIXED_BACKGROUNDS.join(',\n')} { background-color: transparent !important; }
.monaco-workbench .part.editor .title .tab.active { background-color: #ffffff14 !important; }
.monaco-workbench .monaco-editor .view-overlays .current-line,
.monaco-workbench .monaco-editor .margin-view-overlays .current-line { background-color: #ffffff12 !important; }
.monaco-workbench .minimap canvas:not(.minimap-decorations-layer) { filter: url(#background-video-minimap-key); }`;
const seeThroughStyle = document.createElement('style');
document.head.append(seeThroughStyle);

// An SVG filter that turns pixels near the minimap's background luminance transparent and
// keeps brighter text, e.g. on a dark theme alpha = 4 × (luminance − background luminance).
const SVG = 'http://www.w3.org/2000/svg';
const minimapKeySvg = document.createElementNS(SVG, 'svg');
minimapKeySvg.setAttribute('width', '0');
minimapKeySvg.setAttribute('height', '0');
minimapKeySvg.style.position = 'absolute';
const minimapKeyFilter = document.createElementNS(SVG, 'filter');
minimapKeyFilter.id = 'background-video-minimap-key';
minimapKeyFilter.setAttribute('color-interpolation-filters', 'sRGB');
const minimapKeyMatrix = document.createElementNS(SVG, 'feColorMatrix');
minimapKeyMatrix.setAttribute('type', 'matrix');
minimapKeyFilter.append(minimapKeyMatrix);
minimapKeySvg.append(minimapKeyFilter);
document.body.append(minimapKeySvg);
let minimapBackground = '';

// Reads the minimap's background from its bottom-right pixel, which is empty in almost every file.
function updateMinimapKey() {
  const minimap = document.querySelector('.monaco-workbench .minimap canvas:not(.minimap-decorations-layer)');
  if (!minimap?.width) return;
  let pixel;
  try {
    pixel = minimap.getContext('2d')?.getImageData(minimap.width - 1, minimap.height - 1, 1, 1).data;
  } catch {
    return;
  }
  if (!pixel || pixel[3] === 0) return;
  const key = pixel.slice(0, 3).join(',');
  if (key === minimapBackground) return;
  minimapBackground = key;
  const luminance = (0.299 * pixel[0] + 0.587 * pixel[1] + 0.114 * pixel[2]) / 255;
  const direction = luminance < 0.5 ? 1 : -1;
  const gain = 4 * direction;
  minimapKeyMatrix.setAttribute('values', `1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  ${0.299 * gain} ${0.587 * gain} ${0.114 * gain} 0 ${-luminance * gain}`);
}

// Webviews (extension panes such as this one, Pokechi or VS Code Pokémon) get the theme as
// inline variables on their <html>. In code-server they are same-origin frames, so the page
// adopts the same overrides into each one. Cross-origin webviews (VS Code Web) keep their colors.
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
    let sheet = webviewSheets.get(content);
    if (!sheet) {
      sheet = new content.defaultView.CSSStyleSheet();
      sheet.replaceSync(`html {${Object.entries(SEE_THROUGH_COLORS).map(([key, value]) => `--vscode-${key.replace('.', '-')}: ${value} !important;`).join('')}}
        html, body { background-color: transparent !important; }`);
      webviewSheets.set(content, sheet);
    }
    const adopted = content.adoptedStyleSheets.includes(sheet);
    if (enabled && !adopted) content.adoptedStyleSheets = [...content.adoptedStyleSheets, sheet];
    if (!enabled && adopted) content.adoptedStyleSheets = content.adoptedStyleSheets.filter((existing) => existing !== sheet);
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

// What the page shows now. state.json and the side pane both change it; state.json
// fields only apply when they change, so a live change from the pane isn't undone
// by the next poll before the extension has saved it.
const view = { opacity: 0.25, fit: 'cover', area: 'fullscreen', layer: 'over', volume: 1, paused: false };
let polled = {};
let openedUrl = '';
let player = null;
let loading = false;
let error = '';
let lastCommandId;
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
  canvas.style.opacity = String(view.opacity);
  canvas.style.objectFit = view.fit;
  const behind = view.layer === 'behind' && Boolean(player);
  canvas.style.zIndex = behind ? '-1' : '99998';
  document.body.style.background = behind ? '#000' : '';
  seeThroughStyle.textContent = behind ? seeThroughCss : '';
  applyWebviewSeeThrough(behind);
  if (behind) updateMinimapKey();
  gainNode.gain.value = view.volume;
  layout();
}

// Positions the canvas over the editor part or the whole window, and the label in that area's corner.
function layout() {
  const area = view.area === 'editor' ? document.querySelector('.monaco-workbench .part.editor') : null;
  const rect = area ? area.getBoundingClientRect() : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  Object.assign(canvas.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  Object.assign(label.style, { right: `${window.innerWidth - rect.left - rect.width + 12}px`, bottom: `${window.innerHeight - rect.top - rect.height + 12}px` });
}
setInterval(() => {
  layout();
  // Webviews and the minimap come and go as panes and editors open, so keep them in step.
  if (view.layer === 'behind' && player) {
    applyWebviewSeeThrough(true);
    updateMinimapKey();
  }
}, 500);
window.addEventListener('resize', layout);

async function ensureDecoder(track) {
  const loader = extensionDecoders[track.codec];
  if (!loader || registeredDecoders.has(track.codec)) return;
  await loader();
  registeredDecoders.add(track.codec);
}

// fetch() can't take credentials in the URL, so https://user:password@host/path becomes a Basic header.
// Library files get theirs from state.json instead, because the extension keeps the password out of settings.
function sourceFor(url, authorization) {
  const parsed = new URL(url);
  if (parsed.username) {
    authorization = `Basic ${btoa(`${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`)}`;
    parsed.username = parsed.password = '';
  }
  return new UrlSource(parsed.href, authorization ? { requestInit: { headers: { Authorization: authorization } } } : undefined);
}

async function open(url, authorization) {
  player?.dispose();
  player = null;
  error = '';
  canvas.style.display = 'none';
  applyView();
  if (!url) return;
  loading = true;
  sendStatus();
  try {
    const input = new Input({ formats: ALL_FORMATS, source: sourceFor(url, authorization) });
    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) throw new Error('the file has no video track');
    if (!(await videoTrack.canDecode())) throw new Error(`this browser can't decode ${videoTrack.codec ?? videoTrack.internalCodecId} video`);
    const audioTracks = [];
    for (const track of await input.getAudioTracks()) {
      await ensureDecoder(track);
      if (await track.canDecode()) audioTracks.push(track);
    }
    if (url !== openedUrl) return input.dispose?.();
    player = await createPlayer(input, videoTrack, audioTracks);
    canvas.style.display = 'block';
    applyView();
    const saved = Number(localStorage.getItem(positionKey(url)));
    if (saved > 0 && saved < player.duration - 5) await player.seekTo(saved);
    syncPlayback();
    showTime(audioContext.state === 'running' ? '' : 'Click in the editor to start · ');
  } catch (caught) {
    console.error('background-video:', caught);
    const message = String(caught?.message ?? caught);
    const hint = /load failed|failed to fetch|network/i.test(message)
      ? ' (the source may not allow cross-origin reads; try Safari\'s "Disable cross-origin restrictions")'
      : '';
    error = `${message}${hint}`;
    showLabel(`Background video: ${error}`, 10000);
  } finally {
    loading = false;
    sendStatus();
  }
}

// Plays when wanted and the AudioContext is running; otherwise pauses.
function syncPlayback() {
  if (!player) return;
  const shouldPlay = !view.paused && audioContext.state === 'running' && !player.ended;
  if (shouldPlay && !player.playing) player.play();
  if (!shouldPlay && player.playing) player.pause();
}

async function runCommand(type, value) {
  if (!player) return;
  if (type === 'skip') { await player.seekTo(player.time() + value); showTime(); }
  if (type === 'seek') { await player.seekTo(value); showTime(); }
  if (type === 'audioTrack') showLabel(player.setAudioTrack(value));
  if (type === 'nextAudioTrack') showLabel(player.setAudioTrack(player.audioIndex + 1));
  sendStatus();
}

async function applyState(next) {
  const previous = polled;
  polled = next;
  for (const key of ['opacity', 'fit', 'area', 'layer', 'volume']) {
    if (next[key] !== undefined && next[key] !== previous[key]) view[key] = next[key];
  }
  applyView();
  if (next.paused !== previous.paused) {
    view.paused = next.paused;
    syncPlayback();
    if (previous.paused !== undefined) showTime(view.paused ? 'Paused · ' : '');
  }
  if (next.url !== openedUrl) {
    openedUrl = next.url;
    await open(next.url, next.authorization);
  }
  // The first poll only records the current command, so a reload doesn't replay an old seek.
  const commandId = next.command?.id ?? null;
  if (lastCommandId !== undefined && commandId !== null && commandId !== lastCommandId) {
    lastCommandId = commandId;
    await runCommand(next.command.type, next.command.value);
  }
  lastCommandId = commandId;
}

async function poll() {
  try {
    const response = await fetch(`${stateUrl}?t=${Date.now()}`, { cache: 'no-store' });
    if (response.ok) await applyState(await response.json());
  } catch (caught) {
    console.error('background-video: state poll failed', caught);
  }
  setTimeout(poll, POLL_MS);
}

// The side pane is a webview: a cross-origin frame inside this page. It sends
// controls with postMessage, and this page answers each pane with its status.
const panes = new Map();
const PANE_TIMEOUT_MS = 6000;
function sendStatus() {
  const status = {
    source: 'background-video-page',
    url: openedUrl,
    loading,
    error,
    paused: view.paused,
    playing: Boolean(player?.playing),
    audioUnlocked: audioContext.state === 'running',
    time: player ? player.time() : 0,
    duration: player ? player.duration : 0,
    tracks: player ? player.audioTrackLabels : [],
    audioIndex: player ? player.audioIndex : 0,
  };
  for (const [pane, lastSeen] of panes) {
    if (Date.now() - lastSeen > PANE_TIMEOUT_MS) panes.delete(pane);
    else pane.postMessage(status, '*');
  }
}
setInterval(sendStatus, 500);
window.addEventListener('message', async (event) => {
  const message = event.data;
  if (message?.source !== 'background-video-pane' || !event.source) return;
  panes.set(event.source, Date.now());
  const { action, value } = message;
  if (['opacity', 'fit', 'area', 'volume'].includes(action)) {
    view[action] = value;
    applyView();
  }
  if (action === 'paused') {
    view.paused = Boolean(value);
    syncPlayback();
  }
  if (action === 'seeThrough') {
    view.layer = value ? 'behind' : 'over';
    applyView();
  }
  if (['skip', 'seek', 'audioTrack', 'nextAudioTrack'].includes(action)) await runCommand(action, value);
  sendStatus();
});

const savePosition = () => {
  if (player && openedUrl) localStorage.setItem(positionKey(openedUrl), String(player.time()));
};
setInterval(() => { if (player?.playing) savePosition(); }, SAVE_POSITION_MS);
window.addEventListener('pagehide', savePosition);
// requestAnimationFrame stops in a hidden tab while audio keeps going, so redraw from the current time on return.
document.addEventListener('visibilitychange', () => { if (!document.hidden) player?.resyncVideo(); });

// Video frames come from CanvasSink and are drawn when the audio clock reaches them,
// following mediabunny's dev/player.html example.
async function createPlayer(input, videoTrack, audioTracks) {
  const duration = await input.computeDuration();
  canvas.width = videoTrack.displayWidth;
  canvas.height = videoTrack.displayHeight;
  const videoSink = new CanvasSink(videoTrack, { poolSize: 2 });
  let audioIndex = 0;
  let audioSink = audioTracks.length ? new AudioBufferSink(audioTracks[0]) : null;

  const playback = { playing: false, ended: false, startTime: 0, timeAtStart: 0, seekId: 0, disposed: false };
  let frameIterator = null;
  let currentFrame = null;
  let nextFrame = null;
  // Decoded audio waiting to play, as { buffer, timestamp, node }. Pausing stops the
  // nodes but keeps the buffers and the iterator, so resuming is instant.
  let audioIterator = null;
  let audioQueue = [];

  const time = () => (playback.playing ? audioContext.currentTime - playback.startTime + playback.timeAtStart : playback.timeAtStart);

  async function seekFrames() {
    const seekId = ++playback.seekId;
    await frameIterator?.return();
    frameIterator = videoSink.canvases(time());
    const first = (await frameIterator.next()).value;
    const second = (await frameIterator.next()).value;
    if (seekId !== playback.seekId) return;
    currentFrame = first;
    nextFrame = second;
    if (currentFrame) drawingContext.drawImage(currentFrame.canvas, 0, 0);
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
        if (playback.playing) scheduleBuffer(entry);
        // Stay about a second ahead of the clock, and hold while paused.
        while (iterator === audioIterator && (!playback.playing || timestamp - time() >= 1)) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        dropPlayedAudio();
      }
    } catch (error) {
      if (!playback.disposed) console.error('background-video: audio', error);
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
    audioIterator?.return();
    audioIterator = null;
    silenceAudio();
    audioQueue = [];
  }

  async function renderFrame() {
    const now = time();
    if (now >= duration && playback.playing) {
      api.pause();
      playback.ended = true;
      showLabel('Finished');
      return;
    }
    let advanced = false;
    while (currentFrame && nextFrame && nextFrame.timestamp <= now) {
      const seekId = playback.seekId;
      currentFrame = nextFrame;
      advanced = true;
      const following = (await frameIterator.next()).value;
      if (seekId !== playback.seekId) break;
      nextFrame = following;
    }
    if (advanced) drawingContext.drawImage(currentFrame.canvas, 0, 0);
  }

  async function render() {
    if (playback.disposed) return;
    try {
      await renderFrame();
    } catch (error) {
      // Disposing the input mid-decode rejects pending reads; that is expected.
      if (!playback.disposed) console.error('background-video: video', error);
    }
    requestAnimationFrame(render);
  }

  const api = {
    duration,
    time,
    get playing() { return playback.playing; },
    get ended() { return playback.ended; },
    play() {
      playback.startTime = audioContext.currentTime;
      playback.playing = true;
      if (!audioSink) return;
      if (audioIterator) {
        dropPlayedAudio();
        for (const entry of audioQueue) scheduleBuffer(entry);
      } else {
        audioIterator = audioSink.buffers(playback.timeAtStart);
        runAudio(audioIterator);
      }
    },
    pause() {
      playback.timeAtStart = time();
      playback.playing = false;
      silenceAudio();
    },
    async seekTo(seconds) {
      if (playback.playing) api.pause();
      resetAudio();
      playback.timeAtStart = Math.min(Math.max(0, seconds), duration);
      playback.ended = false;
      await seekFrames();
      savePosition();
      syncPlayback();
    },
    async resyncVideo() {
      await seekFrames();
    },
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
      playback.disposed = true;
      api.pause();
      resetAudio();
      frameIterator?.return();
      input.dispose?.();
    },
  };

  await seekFrames();
  requestAnimationFrame(render);
  return api;
}

poll();
