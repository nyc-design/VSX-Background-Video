// Player view (webview). The controls talk to the player in the workbench page with
// postMessage: the webview is a cross-origin frame inside that page, and the page
// answers with its time, duration and tracks. Display changes also go to the
// extension, which saves them as settings and relays this window's commands here.
import '@vscode-elements/elements/dist/vscode-checkbox/index.js';
import '@vscode-elements/elements/dist/vscode-icon/index.js';
import '@vscode-elements/elements/dist/vscode-label/index.js';
import '@vscode-elements/elements/dist/vscode-option/index.js';
import '@vscode-elements/elements/dist/vscode-single-select/index.js';
import '@vscode-elements/elements/dist/vscode-textfield/index.js';
import '@vscode-elements/elements/dist/vscode-toolbar-button/index.js';
import '@vscode-elements/elements/dist/vscode-toolbar-container/index.js';

const vscode = acquireVsCodeApi();
const element = (id) => document.getElementById(id);
const PANE = 'background-video-pane';
const PAGE = 'background-video-page';
// How long a command waits for the page to answer before the pane gives up on it.
const PAGE_WAIT_MS = 6000;
// The page sends status at least every 2 s, so a longer silence means its player stopped.
const PAGE_SILENT_MS = 5000;
const OUTBOX_LIMIT = 50;
const PLAYER_NOT_RUNNING = 'the player isn\'t running in this window. Reload the window after installing or updating the extension.';

let status = null;
let lastStatusAt = 0;
let seeking = false;
let shortcuts = {};
let shownUrl = null;
let reported = '';
let lastSettings = null;
let displaySent = false;
// The workbench page's origin, learned from its first status. Commands go only there.
let pageOrigin = null;
// Commands waiting for the page, e.g. { action: 'open', value, relayId: 3, at }.
const outbox = [];

// Writes a property only when it changes. The page sends status twice a second while playing.
const setIfChanged = (target, key, value) => {
  if (target[key] !== value) target[key] = value;
};

const toExtension = (message) => vscode.postMessage(message);
const pageAnswering = () => pageOrigin !== null && Date.now() - lastStatusAt < PAGE_SILENT_MS;

// Tells the extension whether a command it relayed (relayId) reached the page.
function answerRelay(item, ok) {
  if (item.relayId !== undefined) toExtension({ type: 'relayed', id: item.relayId, ok, error: ok ? undefined : PLAYER_NOT_RUNNING });
}

// Commands wait until the page has answered and then go only to its origin, never '*',
// because open carries the Library's Basic auth header.
function flushOutbox() {
  if (!pageAnswering()) return;
  for (const item of outbox.splice(0)) {
    window.top.postMessage({ source: PANE, action: item.action, value: item.value }, pageOrigin);
    answerRelay(item, true);
  }
}
function toPage(action, value, relayId) {
  outbox.push({ action, value, relayId, at: Date.now() });
  if (outbox.length > OUTBOX_LIMIT) answerRelay(outbox.shift(), false);
  flushOutbox();
}
function expireOutbox() {
  while (outbox.length && Date.now() - outbox[0].at > PAGE_WAIT_MS) answerRelay(outbox.shift(), false);
}
// The hello carries nothing, so it can go before the page's origin is known.
const sayHello = () => window.top.postMessage({ source: PANE, action: 'hello' }, '*');

// The extension's messages come from the webview host frame, this frame's real parent. VS Code
// sets window.parent to window here, so the host is recognised by having this frame as a child.
function isHostFrame(source) {
  try {
    for (let index = 0; index < source.length; index += 1) if (source[index] === window) return true;
  } catch {
    // Not a window.
  }
  return false;
}

const formatTime = (seconds) => {
  const whole = Math.max(0, Math.floor(seconds || 0));
  const hours = Math.floor(whole / 3600);
  const minutes = String(Math.floor((whole % 3600) / 60)).padStart(hours ? 2 : 1, '0');
  return `${hours ? `${hours}:` : ''}${minutes}:${String(whole % 60).padStart(2, '0')}`;
};
const fileName = (url) => {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? url);
  } catch {
    return url;
  }
};

// The track left of the thumb is drawn in the progress bar color through --fill.
function paintSlider(input) {
  const fraction = (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min));
  const fill = `${(fraction * 100).toFixed(1)}%`;
  if (input.style.getPropertyValue('--fill') !== fill) input.style.setProperty('--fill', fill);
}

// Sliders preview live in the page while dragging and are saved when released.
function bindSlider(key) {
  const input = element(key);
  input.addEventListener('input', () => {
    paintSlider(input);
    element(`${key}-value`).textContent = `${Math.round(Number(input.value) * 100)}%`;
    toPage(key, Number(input.value));
  });
  input.addEventListener('change', () => toExtension({ type: 'setting', key, value: Number(input.value) }));
}
function bindSelect(key) {
  element(key).addEventListener('change', (event) => {
    toPage(key, event.target.value);
    toExtension({ type: 'setting', key, value: event.target.value });
  });
}
bindSlider('volume');
bindSlider('opacity');
bindSelect('fit');
bindSelect('area');
bindSelect('subtitleLayer');
element('stats').addEventListener('change', (event) => toPage('stats', event.target.checked));
element('see-through').addEventListener('change', (event) => {
  toPage('seeThrough', event.target.checked);
  toExtension({ type: 'setting', key: 'seeThrough', value: event.target.checked });
});

const openTypedUrl = () => {
  const url = element('url').value.trim();
  if (url) toExtension({ type: 'open', url });
};
// The text field submits the form on Enter itself, so Enter has no handler of its own here;
// a second one opened every typed URL twice.
element('open-form').addEventListener('submit', (event) => { event.preventDefault(); openTypedUrl(); });
element('open').addEventListener('click', openTypedUrl);
element('close').addEventListener('click', () => toPage('close'));

element('play').addEventListener('click', () => toPage('paused', !status?.paused));
element('back').addEventListener('click', () => toPage('skip', -10));
element('forward').addEventListener('click', () => toPage('skip', 30));
element('seek').addEventListener('input', () => {
  seeking = true;
  paintSlider(element('seek'));
  if (status) element('time').textContent = formatTime(Number(element('seek').value) * status.duration);
});
element('seek').addEventListener('change', () => {
  seeking = false;
  if (status) toPage('seek', Number(element('seek').value) * status.duration);
});
element('audio-track').addEventListener('change', (event) => toPage('audioTrack', Number(event.target.value)));
element('subtitle-track').addEventListener('change', (event) => toPage('subtitleTrack', Number(event.target.value)));

// Fills a select with labels, keeping it as it is when they haven't changed.
function fillSelect(select, options) {
  const current = [...select.querySelectorAll('vscode-option')].map((option) => `${option.value}=${option.textContent}`);
  if (current.join('\n') === options.map(([value, text]) => `${value}=${text}`).join('\n')) return;
  select.replaceChildren(...options.map(([value, text]) => {
    const option = document.createElement('vscode-option');
    option.value = String(value);
    option.textContent = text;
    return option;
  }));
}

const withShortcut = (text, name) => (shortcuts[name] ? `${text} (${shortcuts[name]})` : text);
function renderShortcuts() {
  for (const [id, text, name] of [['back', 'Back 10 seconds', 'skipBack'], ['forward', 'Forward 30 seconds', 'skipForward']]) {
    element(id).label = element(id).title = withShortcut(text, name);
  }
}

// The page can't read VS Code settings, so the pane passes on the display ones.
const displayOf = (settings) => ({
  opacity: settings.opacity,
  fit: settings.fit,
  area: settings.area,
  volume: settings.volume,
  subtitleLayer: settings.subtitleLayer,
  layer: settings.seeThrough ? 'behind' : 'over',
  shortcuts: settings.shortcuts || {},
});

// Shows display values in the controls, leaving alone the one being changed.
function renderDisplay(display) {
  for (const key of ['volume', 'opacity']) {
    if (document.activeElement !== element(key)) setIfChanged(element(key), 'value', String(display[key]));
    setIfChanged(element(`${key}-value`), 'textContent', `${Math.round(Number(element(key).value) * 100)}%`);
    paintSlider(element(key));
  }
  for (const key of ['fit', 'area', 'subtitleLayer']) setIfChanged(element(key), 'value', display[key]);
  setIfChanged(element('see-through'), 'checked', display.layer === 'behind');
}

// The first settings go to the page in full. Later ones only pass on what changed: VS Code
// doesn't tell this window about another window's change, so its other values may be stale.
function renderSettings(settings) {
  const display = displayOf(settings);
  if (!lastSettings) toPage('display', display);
  else {
    const previous = displayOf(lastSettings);
    const changed = Object.fromEntries(Object.entries(display).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(previous[key])));
    if (Object.keys(changed).length) toPage('display', changed);
  }
  lastSettings = settings;
  // The deprecated backgroundVideo.url setting only prefills the field.
  if (document.activeElement !== element('url') && !element('url').value) element('url').value = settings.url || '';
  shortcuts = settings.shortcuts || {};
  renderShortcuts();
  if (!status) renderDisplay(display);
}

function renderStatus(next) {
  // The page may load after the pane's first settings, so it gets them once more on its first status.
  if (!displaySent && lastSettings) {
    displaySent = true;
    toPage('display', displayOf(lastSettings));
  }
  status = next;
  if (status.display) renderDisplay(status.display);
  lastStatusAt = Date.now();
  const hasVideo = Boolean(status.duration);
  if (status.url !== shownUrl && document.activeElement !== element('url')) {
    if (status.url) element('url').value = status.url;
    shownUrl = status.url;
  }
  // The extension shows this window's play state in the status bar.
  const summary = JSON.stringify({ url: status.url, paused: status.paused });
  if (summary !== reported) {
    reported = summary;
    toExtension({ type: 'status', url: status.url, paused: status.paused });
  }
  const play = element('play');
  const playLabel = withShortcut(status.paused ? 'Play' : 'Pause', 'togglePlay');
  setIfChanged(play, 'icon', status.paused ? 'play' : 'debug-pause');
  setIfChanged(play, 'label', playLabel);
  setIfChanged(play, 'title', playLabel);
  setIfChanged(element('title'), 'textContent', status.url ? fileName(status.url) : 'No video open');
  setIfChanged(element('title'), 'title', status.url ? fileName(status.url) : '');
  setIfChanged(element('seek'), 'disabled', !hasVideo);
  if (!seeking) {
    setIfChanged(element('seek'), 'value', String(hasVideo ? status.time / status.duration : 0));
    paintSlider(element('seek'));
    setIfChanged(element('time'), 'textContent', formatTime(status.time));
  }
  setIfChanged(element('duration'), 'textContent', formatTime(status.duration));

  const select = element('audio-track');
  const labels = status.tracks || [];
  fillSelect(select, labels.map((label, index) => [index, label]));
  setIfChanged(select, 'value', String(status.audioIndex ?? 0));
  setIfChanged(select, 'disabled', labels.length < 2);

  const subtitleSelect = element('subtitle-track');
  const subtitleLabels = status.subtitles || [];
  fillSelect(subtitleSelect, [[-1, subtitleLabels.length ? 'Off' : 'None found'], ...subtitleLabels.map((label, index) => [index, label])]);
  setIfChanged(subtitleSelect, 'value', String(status.subtitleIndex ?? -1));
  setIfChanged(subtitleSelect, 'disabled', !subtitleLabels.length);

  let message = '';
  if (status.error) message = status.error;
  else if (status.loading) message = 'Opening…';
  else if (status.buffering && status.audioUnlocked) message = 'Buffering…';
  else if (status.url && !status.audioUnlocked) message = 'Click or type in the editor once to start the sound.';
  setIfChanged(element('status'), 'textContent', message);
  setIfChanged(element('status'), 'className', status.error ? 'status error' : 'status');
}

window.addEventListener('message', (event) => {
  const message = event.data;
  if (message?.source === PAGE) {
    // Any frame can post here, so status counts only from the workbench page itself.
    if (event.source !== window.top) return;
    pageOrigin = event.origin;
    renderStatus(message);
    flushOutbox();
  } else if (isHostFrame(event.source)) {
    if (message?.type === 'settings') renderSettings(message.settings);
    // This window's commands from the extension (Library clicks, palette commands), passed on to the page.
    else if (message?.type === 'relay') toPage(message.action, message.value, message.id);
  }
});

// The page forgets a pane it hasn't heard from in a few seconds, so keep saying hello.
sayHello();
setInterval(expireOutbox, 500);
setInterval(() => {
  sayHello();
  if (Date.now() - lastStatusAt > PAGE_SILENT_MS) {
    element('status').className = 'status';
    element('status').textContent = 'The player isn\'t running in this window. Reload the window after installing or updating the extension.';
  }
}, 2000);
toExtension({ type: 'ready' });
