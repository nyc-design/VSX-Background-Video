// Side pane controls. Playback controls go straight to the player in the workbench
// page with postMessage (the webview is a cross-origin frame inside that page), so
// the seek bar and time update live. Changes that should persist also go to the
// extension, which saves them as settings.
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
const percent = (value) => `${Math.round(value * 100)}%`;

// Sliders preview live in the page while dragging and are saved when released.
function bindSlider(key) {
  const input = element(key);
  input.addEventListener('input', () => {
    element(`${key}-value`).textContent = percent(Number(input.value));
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
  toExtension({ type: 'setting', key: 'seeThrough', value: event.target.checked });
});

element('open-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const url = element('url').value.trim();
  if (url) toExtension({ type: 'open', url });
});
element('close').addEventListener('click', () => toExtension({ type: 'close' }));
element('play').addEventListener('click', () => {
  const paused = !status?.paused;
  toPage('paused', paused);
  toExtension({ type: 'paused', value: paused });
});
element('back').addEventListener('click', () => toPage('skip', -10));
element('forward').addEventListener('click', () => toPage('skip', 30));
element('seek').addEventListener('input', () => {
  seeking = true;
  if (status) element('time').textContent = `${formatTime(Number(element('seek').value) * status.duration)} / ${formatTime(status.duration)}`;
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
    element(`${key}-value`).textContent = percent(Number(element(key).value));
  }
  element('fit').value = settings.fit;
  element('area').value = settings.area;
  element('see-through').checked = settings.seeThrough;
}

function renderStatus(next) {
  status = next;
  lastStatusAt = Date.now();
  const hasVideo = Boolean(status.duration);
  element('play').textContent = status.paused ? 'Play' : 'Pause';
  element('seek').disabled = !hasVideo;
  if (!seeking && hasVideo) {
    element('seek').value = status.time / status.duration;
    element('time').textContent = `${formatTime(status.time)} / ${formatTime(status.duration)}`;
  }
  const select = element('audio-track');
  const labels = status.tracks || [];
  if (select.options.length !== labels.length || [...select.options].some((option, index) => option.text !== labels[index])) {
    select.replaceChildren(...labels.map((label, index) => new Option(label, index)));
  }
  select.value = String(status.audioIndex ?? 0);
  select.disabled = labels.length < 2;

  const messages = [];
  if (status.error) messages.push(status.error);
  else if (status.loading) messages.push('Opening…');
  else if (status.url && !status.audioUnlocked) messages.push('Click or type in the editor once to start the sound.');
  if (!status.url) messages.push('No video open.');
  element('status').textContent = messages.join('\n');
  element('status').className = status.error ? 'error' : 'muted';
}

window.addEventListener('message', (event) => {
  const message = event.data;
  if (message?.source === PAGE) renderStatus(message);
  else if (message?.type === 'settings') renderSettings(message.settings);
});

// The page forgets a pane it hasn't heard from in a few seconds, so keep saying hello.
toPage('hello');
setInterval(() => {
  toPage('hello');
  if (Date.now() - lastStatusAt > 5000) {
    element('status').className = 'muted';
    element('status').textContent = 'The player is not running in this window. Reload the window if the extension was just installed or updated.';
  }
}, 2000);
toExtension({ type: 'ready' });
