// Player view (webview). The controls talk to the player in the workbench page with
// postMessage, and the page answers with its time, duration and tracks. The pane also
// adds the player to the page when it isn't there yet (shared/pane/page-script.js). Display changes also go to the
// extension, which saves them as settings and relays this window's commands here.
import '@vscode-elements/elements/dist/vscode-checkbox/index.js';
import '@vscode-elements/elements/dist/vscode-icon/index.js';
import '@vscode-elements/elements/dist/vscode-label/index.js';
import '@vscode-elements/elements/dist/vscode-option/index.js';
import '@vscode-elements/elements/dist/vscode-single-select/index.js';
import '@vscode-elements/elements/dist/vscode-textfield/index.js';
import '@vscode-elements/elements/dist/vscode-toolbar-button/index.js';
import '@vscode-elements/elements/dist/vscode-toolbar-container/index.js';
import { DISPLAY_KEYS, PAGE_SOURCE, PANE_SOURCE, PLAYER_NOT_RUNNING, SKIP_BACK_SECONDS, SKIP_FORWARD_SECONDS, formatTime, isChildFrame } from './common.js';
import { fillSelect, paintSlider, setIfChanged } from '../../../shared/pane/controls.js';
import { PAGE_SILENT, PAGE_WAIT_MS, addPageScript, greetPage, outdatedNote, pageScriptReport } from '../../../shared/pane/page-script.js';

const vscode = acquireVsCodeApi();
// The controls are vscode-elements components, whose properties (value, checked) HTMLElement lacks.
/** @type {(id: string) => any} */
const element = (id) => document.getElementById(id);
const OUTBOX_LIMIT = 50;

let status = null;
let seeking = false;
let shortcuts = {};
let shownUrl = null;
let reported = '';
let lastSettings = null;
let displaySent = false;
// Shown in the status line while the page runs the player of the build before an update.
let updateNote = '';
// The workbench page's origin, learned from its first status. Commands go only there.
// The pane lives inside the page, so once the page has answered it stays.
let pageOrigin = null;
// Commands waiting for the page, e.g. { action: 'open', value, relayId: 3, at }.
const outbox = [];
let outboxTimer = null;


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

// Whether the pane failed to add the player to the page, as in VS Code Web and the desktop app.
let pageUnreachable = false;
// The hello carries nothing, so it can go before the page's origin is known. The page answers
// with its status; until it does, the hello repeats for PAGE_WAIT_MS.
let stopGreeting = () => {};
function startGreeting() {
  stopGreeting();
  stopGreeting = greetPage(() => window.top.postMessage({ source: PANE_SOURCE, action: 'hello' }, '*'), () => {
    element('status').className = 'status error';
    element('status').textContent = `Background Video: ${PLAYER_NOT_RUNNING}`;
    if (pageUnreachable) toExtension(PAGE_SILENT);
  });
}

const fileName = (url) => {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? url);
  } catch {
    return url;
  }
};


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
element('show').addEventListener('change', (event) => {
  toPage('show', event.target.checked);
  toExtension({ type: 'setting', key: 'show', value: event.target.checked });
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


const withShortcut = (text, name) => (shortcuts[name] ? `${text} (${shortcuts[name]})` : text);
function renderShortcuts() {
  for (const [id, text, name] of [['back', `Back ${SKIP_BACK_SECONDS} seconds`, 'skipBack'], ['forward', `Forward ${SKIP_FORWARD_SECONDS} seconds`, 'skipForward']]) {
    element(id).label = element(id).title = withShortcut(text, name);
  }
}

// The page can't read VS Code settings, so the pane passes on the display ones.
const displayOf = (settings) => ({
  ...Object.fromEntries(DISPLAY_KEYS.map((key) => [key, settings[key]])),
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
  setIfChanged(element('see-through'), 'checked', Boolean(display.seeThrough));
  setIfChanged(element('show'), 'checked', display.show !== false);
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
  stopGreeting();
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

  let message = updateNote;
  if (status.error) message = status.error;
  else if (status.loading) message = 'Opening…';
  else if (status.needsClick) message = 'Click or type in the editor once to start the sound.';
  else if (status.buffering) message = 'Buffering…';
  setIfChanged(element('status'), 'textContent', message);
  setIfChanged(element('status'), 'className', status.error ? 'status error' : 'status');
}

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
    else if (message?.type === 'pageScript') {
      const added = addPageScript(message.path);
      const report = pageScriptReport(added);
      if (added === 'outdated') updateNote = outdatedNote('Background Video');
      toExtension(report);
      pageUnreachable = added === 'unreachable';
      // A player added just now may miss the hellos sent so far, so the greeting starts again.
      if (report.added && pageOrigin === null) startGreeting();
    }
  }
});

startGreeting();
toExtension({ type: 'ready' });
