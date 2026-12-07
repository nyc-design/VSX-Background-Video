// Player view (webview). The controls talk to the player in the workbench page with
// postMessage: the webview is a cross-origin frame inside that page, and the page
// answers with its time, duration and tracks. Changes that should persist also go
// to the extension, which saves them as settings and relays keyboard commands here.
import '@vscode-elements/elements/dist/vscode-checkbox/index.js';
import '@vscode-elements/elements/dist/vscode-collapsible/index.js';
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

let status = null;
let lastStatusAt = 0;
let seeking = false;

const toPage = (action, value) => window.top.postMessage({ source: PANE, action, value }, '*');
const toExtension = (message) => vscode.postMessage(message);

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
  input.style.setProperty('--fill', `${(fraction * 100).toFixed(1)}%`);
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
element('see-through').addEventListener('change', (event) => {
  toPage('seeThrough', event.target.checked);
  toExtension({ type: 'setting', key: 'seeThrough', value: event.target.checked });
});

const openTypedUrl = () => {
  const url = element('url').value.trim();
  if (url) toExtension({ type: 'open', url });
};
element('open-form').addEventListener('submit', (event) => { event.preventDefault(); openTypedUrl(); });
element('url').addEventListener('keydown', (event) => { if (event.key === 'Enter') openTypedUrl(); });
element('open').addEventListener('click', openTypedUrl);
element('close').addEventListener('click', () => toExtension({ type: 'close' }));

function setPaused(paused) {
  toPage('paused', paused);
  toExtension({ type: 'paused', value: paused });
}
element('play').addEventListener('click', () => setPaused(!status?.paused));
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

function renderSettings(settings) {
  if (document.activeElement !== element('url')) element('url').value = settings.url || '';
  for (const key of ['volume', 'opacity']) {
    if (document.activeElement !== element(key)) element(key).value = settings[key];
    element(`${key}-value`).textContent = `${Math.round(Number(element(key).value) * 100)}%`;
    paintSlider(element(key));
  }
  element('fit').value = settings.fit;
  element('area').value = settings.area;
  element('see-through').checked = settings.seeThrough;
}

function renderStatus(next) {
  status = next;
  lastStatusAt = Date.now();
  const hasVideo = Boolean(status.duration);
  const play = element('play');
  const playLabel = status.paused ? 'Play (Ctrl+Alt+P)' : 'Pause (Ctrl+Alt+P)';
  if (play.icon !== (status.paused ? 'play' : 'debug-pause')) play.icon = status.paused ? 'play' : 'debug-pause';
  play.label = playLabel;
  play.title = playLabel;
  element('title').textContent = status.url ? fileName(status.url) : 'No video open';
  element('title').title = status.url ? fileName(status.url) : '';
  element('seek').disabled = !hasVideo;
  if (!seeking) {
    element('seek').value = hasVideo ? status.time / status.duration : 0;
    paintSlider(element('seek'));
    element('time').textContent = formatTime(status.time);
  }
  element('duration').textContent = formatTime(status.duration);

  const select = element('audio-track');
  const labels = status.tracks || [];
  const current = [...select.querySelectorAll('vscode-option')].map((option) => option.textContent);
  if (current.join('\n') !== labels.join('\n')) {
    select.replaceChildren(...labels.map((label, index) => {
      const option = document.createElement('vscode-option');
      option.value = String(index);
      option.textContent = label;
      return option;
    }));
  }
  select.value = String(status.audioIndex ?? 0);
  select.disabled = labels.length < 2;

  let message = '';
  if (status.error) message = status.error;
  else if (status.loading) message = 'Opening…';
  else if (status.url && !status.audioUnlocked) message = 'Click or type in the editor once to start the sound.';
  element('status').textContent = message;
  element('status').className = status.error ? 'status error' : 'status';
}

window.addEventListener('message', (event) => {
  const message = event.data;
  if (message?.source === PAGE) renderStatus(message);
  else if (message?.type === 'settings') renderSettings(message.settings);
  // Keyboard commands from the extension, forwarded to the page without waiting for its state.json poll.
  else if (message?.type === 'relay') toPage(message.action, message.value);
});

// The page forgets a pane it hasn't heard from in a few seconds, so keep saying hello.
toPage('hello');
setInterval(() => {
  toPage('hello');
  if (Date.now() - lastStatusAt > 5000) {
    element('status').className = 'status';
    element('status').textContent = 'The player isn\'t running in this window. Reload the window after installing or updating the extension.';
  }
}, 2000);
toExtension({ type: 'ready' });
