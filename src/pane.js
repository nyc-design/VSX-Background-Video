// Player view (webview). The controls talk to the player in the workbench page with
// postMessage: the webview is a cross-origin frame inside that page, and the page
// answers with its time, duration and tracks. Display and image changes also go to the
// extension, which saves them as settings and relays this window's commands here.
// The extension downloads each image, and the layers it sends back go to the page with the display.
import '@vscode-elements/elements/dist/vscode-checkbox/index.js';
import '@vscode-elements/elements/dist/vscode-icon/index.js';
import '@vscode-elements/elements/dist/vscode-label/index.js';
import '@vscode-elements/elements/dist/vscode-option/index.js';
import '@vscode-elements/elements/dist/vscode-single-select/index.js';
import '@vscode-elements/elements/dist/vscode-textfield/index.js';
import '@vscode-elements/elements/dist/vscode-toolbar-button/index.js';
import '@vscode-elements/elements/dist/vscode-toolbar-container/index.js';
import { DEFAULT_ROTATION_SECONDS, DISPLAY_KEYS, IMAGE_AREAS, PAGE_SOURCE, PANE_SOURCE, PLAYER_NOT_RUNNING, ROTATION_STOPS, SKIP_BACK_SECONDS, SKIP_FORWARD_SECONDS, formatInterval, formatTime, isChildFrame, rotationStopIndex } from './common.js';

const vscode = acquireVsCodeApi();
const element = (id) => document.getElementById(id);
// How long a command waits for the page to answer before the pane gives up on it.
const PAGE_WAIT_MS = 6000;
const HELLO_RETRY_MS = 1000;
const OUTBOX_LIMIT = 50;

let status = null;
let seeking = false;
let shortcuts = {};
let shownUrl = null;
let reported = '';
let lastSettings = null;
let displaySent = false;
// The workbench page's origin, learned from its first status. Commands go only there.
// The pane lives inside the page, so once the page has answered it stays.
let pageOrigin = null;
// Commands waiting for the page, e.g. { action: 'open', value, relayId: 3, at }.
const outbox = [];
let outboxTimer = null;

// Writes a property only when it changes. The page sends status twice a second while playing.
const setIfChanged = (target, key, value) => {
  if (target[key] !== value) target[key] = value;
};

const toExtension = (message) => vscode.postMessage(message);

// Tells the extension whether a command it relayed (relayId) reached the page.
function answerRelay(item, ok) {
  if (item.relayId !== undefined) toExtension({ type: 'relayed', id: item.relayId, ok, error: ok ? undefined : PLAYER_NOT_RUNNING });
}

// Fails the commands the page hasn't taken within PAGE_WAIT_MS, with one timer for the oldest.
function expireOutbox() {
  clearTimeout(outboxTimer);
  outboxTimer = null;
  while (outbox.length && Date.now() - outbox[0].at >= PAGE_WAIT_MS) answerRelay(outbox.shift(), false);
  if (outbox.length) outboxTimer = setTimeout(expireOutbox, outbox[0].at + PAGE_WAIT_MS - Date.now());
}

// Commands wait until the page has answered and then go only to its origin, never '*',
// because open carries the Library's Basic auth header.
function flushOutbox() {
  if (pageOrigin !== null) {
    for (const item of outbox.splice(0)) {
      window.top.postMessage({ source: PANE_SOURCE, action: item.action, value: item.value }, pageOrigin);
      answerRelay(item, true);
    }
  }
  expireOutbox();
}
function toPage(action, value, relayId) {
  outbox.push({ action, value, relayId, at: Date.now() });
  if (outbox.length > OUTBOX_LIMIT) answerRelay(outbox.shift(), false);
  flushOutbox();
}

// The hello carries nothing, so it can go before the page's origin is known. The page answers
// with its status; until it does, the hello repeats for PAGE_WAIT_MS.
let helloTimer = null;
function greetPage(started = Date.now()) {
  window.top.postMessage({ source: PANE_SOURCE, action: 'hello' }, '*');
  if (Date.now() - started < PAGE_WAIT_MS) helloTimer = setTimeout(() => greetPage(started), HELLO_RETRY_MS);
  else {
    element('status').className = 'status error';
    element('status').textContent = `Background Video: ${PLAYER_NOT_RUNNING}`;
  }
}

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
element('back').addEventListener('click', () => toPage('skip', -SKIP_BACK_SECONDS));
element('forward').addEventListener('click', () => toPage('skip', SKIP_FORWARD_SECONDS));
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
  for (const [id, text, name] of [['back', `Back ${SKIP_BACK_SECONDS} seconds`, 'skipBack'], ['forward', `Forward ${SKIP_FORWARD_SECONDS} seconds`, 'skipForward']]) {
    element(id).label = element(id).title = withShortcut(text, name);
  }
}

// The page can't read VS Code settings, so the pane passes on the display ones, and the background
// image layers the extension last synced (layers is absent until the first sync finishes).
const displayOf = (settings) => ({
  ...Object.fromEntries(DISPLAY_KEYS.map((key) => [key, settings[key]])),
  shortcuts: settings.shortcuts || {},
  ...(settings.layers ? { layers: settings.layers } : {}),
});

// Shows display values in the controls, leaving alone the one being changed.
function renderDisplay(display) {
  for (const key of ['volume', 'opacity']) {
    if (document.activeElement !== element(key)) setIfChanged(element(key), 'value', String(display[key]));
    setIfChanged(element(`${key}-value`), 'textContent', `${Math.round(Number(element(key).value) * 100)}%`);
    paintSlider(element(key));
  }
  for (const key of ['fit', 'area', 'subtitleLayer']) setIfChanged(element(key), 'value', display[key]);
  setIfChanged(element('see-through'), 'checked', Boolean(display.seeThrough));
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
  renderImages();
  if (!status) renderDisplay(display);
}

function renderStatus(next) {
  clearTimeout(helloTimer);
  // The page may load after the pane's first settings, so it gets them once more on its first status.
  if (!displaySent && lastSettings) {
    displaySent = true;
    toPage('display', displayOf(lastSettings));
  }
  status = next;
  if (status.display) renderDisplay(status.display);
  setIfChanged(element('stats'), 'checked', Boolean(status.stats));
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
  else if (status.needsClick) message = 'Click or type in the editor once to start the sound.';
  else if (status.buffering) message = 'Buffering…';
  setIfChanged(element('status'), 'textContent', message);
  setIfChanged(element('status'), 'className', status.error ? 'status error' : 'status');
}

// The Images section edits one area's images at a time; which one is remembered across reloads of the pane.
// Changes go to the extension, which saves backgroundVideo.images, downloads the images and sends back new settings.
let imageArea = vscode.getState()?.imageArea ?? 'fullscreen';
let renderedImages = '';
// A typed URL stays in the field until the image is added, so a failed download doesn't lose it.
let pendingImageUrl = '';
const changeImages = (action, details) => toExtension({ type: 'image', action, area: imageArea, ...details });

fillSelect(element('image-area'), Object.entries(IMAGE_AREAS));
element('image-area').value = imageArea;
element('image-area').addEventListener('change', (event) => {
  imageArea = event.target.value;
  vscode.setState({ ...vscode.getState(), imageArea });
  renderImages();
});
const addTypedImage = () => {
  pendingImageUrl = element('image-url').value.trim();
  if (pendingImageUrl) changeImages('add', { url: pendingImageUrl });
};
element('image-form').addEventListener('submit', (event) => { event.preventDefault(); addTypedImage(); });
element('add-image').addEventListener('click', addTypedImage);
element('image-rotate').addEventListener('change', (event) => changeImages('rotate', { value: event.target.checked }));
const showInterval = () => {
  paintSlider(element('image-interval'));
  setIfChanged(element('image-interval-value'), 'textContent', formatInterval(ROTATION_STOPS[Number(element('image-interval').value)]));
};
element('image-interval').addEventListener('input', showInterval);
element('image-interval').addEventListener('change', () => changeImages('interval', { value: ROTATION_STOPS[Number(element('image-interval').value)] }));

function imageRow(url, failure) {
  const row = document.createElement('li');
  const name = document.createElement('span');
  name.className = failure ? 'name failed' : 'name';
  name.textContent = fileName(url);
  name.title = failure ? `${url}\nCouldn't load: ${failure.message}` : url;
  const remove = document.createElement('vscode-toolbar-button');
  remove.icon = 'close';
  remove.label = remove.title = 'Remove image';
  remove.addEventListener('click', () => changeImages('remove', { url }));
  row.append(name, remove);
  return row;
}

function renderImages() {
  const group = lastSettings?.images?.[imageArea] ?? { urls: [], rotate: false, interval: DEFAULT_ROTATION_SECONDS };
  const failures = lastSettings?.imageFailures ?? [];
  if (pendingImageUrl && group.urls.includes(pendingImageUrl)) {
    pendingImageUrl = '';
    element('image-url').value = '';
  }
  const key = JSON.stringify([imageArea, group.urls, failures]);
  if (key !== renderedImages) {
    renderedImages = key;
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = 'No images in this area';
    element('image-list').replaceChildren(...(group.urls.length
      ? group.urls.map((url) => imageRow(url, failures.find((failure) => failure.url === url)))
      : [empty]));
  }
  setIfChanged(element('image-rotate'), 'checked', group.rotate);
  setIfChanged(element('image-interval'), 'disabled', !group.rotate);
  if (document.activeElement !== element('image-interval')) setIfChanged(element('image-interval'), 'value', String(rotationStopIndex(group.interval)));
  showInterval();
}
renderImages();

window.addEventListener('message', (event) => {
  const message = event.data;
  if (message?.source === PAGE_SOURCE) {
    // Any frame can post here, so status counts only from the workbench page itself.
    if (event.source !== window.top) return;
    pageOrigin = event.origin;
    renderStatus(message);
    flushOutbox();
  } else if (isChildFrame(event.source, window)) {
    // The extension's messages come from the webview host frame, this frame's real parent.
    if (message?.type === 'settings') renderSettings(message.settings);
    // This window's commands from the extension (Library clicks, palette commands), passed on to the page.
    else if (message?.type === 'relay') toPage(message.action, message.value, message.id);
  }
});

greetPage();
toExtension({ type: 'ready' });
