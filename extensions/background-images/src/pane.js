// Background Images view (webview). Every change goes to the extension, which saves it in the default
// state or the workspace's own (see store.js), fetches the images and sends back the state and the
// page's layers. The pane passes the layers to this window's page; other windows follow the files (see page.js).
import '@vscode-elements/elements/dist/vscode-button/index.js';
import '@vscode-elements/elements/dist/vscode-checkbox/index.js';
import '@vscode-elements/elements/dist/vscode-icon/index.js';
import '@vscode-elements/elements/dist/vscode-label/index.js';
import '@vscode-elements/elements/dist/vscode-option/index.js';
import '@vscode-elements/elements/dist/vscode-single-select/index.js';
import '@vscode-elements/elements/dist/vscode-textfield/index.js';
import '@vscode-elements/elements/dist/vscode-toolbar-button/index.js';
import { AREAS, FITS, MAX_FILE_BYTES, PAGE_SOURCE, PANE_SOURCE, ROTATION_STOPS, formatInterval, imageLabel, rotationStopIndex } from './common.js';
import { isChildFrame } from '../../../shared/frames.js';
import { fillSelect, paintSlider, setIfChanged } from '../../../shared/pane/controls.js';
import { PAGE_SILENT, addPageScript, greetPage, outdatedNote, pageScriptReport } from '../../../shared/pane/page-script.js';

const vscode = acquireVsCodeApi();
// The controls are vscode-elements components, whose properties (value, checked) HTMLElement lacks.
/** @type {(id: string) => any} */
const element = (id) => document.getElementById(id);
const toExtension = (message) => vscode.postMessage(message);

// The extension's last state, e.g. { enabled, seeThrough, workspace: true, areas: { editor: { own: false, images, opacity, fit, rotate, interval } } }.
// own says the area shows the workspace's own images; workspace says a folder is open, so it can have some.
let state = null;
// The extension's failures (downloads), e.g. [{ image: { url }, message }], and the page's: the cached
// files this browser can't play, which sources (cached file → image) maps back to the area's list.
let failures = [];
let sources = {};
let unplayable = [];
// The cached file each area shows in this window, from the page, e.g. { editor: '3f9c0a1be2d47781.jpg' }.
// It differs from the area's current image while the area rotates.
let showing = {};
const sameImage = (left, right) => left?.url === right?.url && left?.saved === right?.saved;
const UNPLAYABLE_MESSAGE = 'this browser can\'t play this video. Use an H.264 MP4 or a WebM.';
const allFailures = () => [...failures, ...unplayable.filter((file) => sources[file]).map((file) => ({ image: sources[file], message: UNPLAYABLE_MESSAGE }))];
// The area being edited, remembered across reloads of the pane.
let area = vscode.getState()?.area ?? 'fullscreen';
// A typed URL stays in the field until the image is added, so a failed download doesn't lose it.
let pendingUrl = '';
let renderedList = '';
// Stops the hellos to a page the pane couldn't add the script to (see the pageScript message).
let stopGreeting = () => {};

const change = (action, details = {}) => toExtension({ type: 'change', action, area, ...details });
const showStatus = (text, isError = false) => {
  element('status').textContent = text;
  element('status').className = isError ? 'status error' : 'status';
};

fillSelect(element('area'), Object.entries(AREAS));
fillSelect(element('fit'), Object.entries(FITS));
element('area').value = area;
element('area').addEventListener('change', (event) => {
  area = event.target.value;
  vscode.setState({ ...vscode.getState(), area });
  render();
});
element('own').addEventListener('change', (event) => change('own', { value: event.target.checked }));
element('reset-own').addEventListener('click', () => change('resetOwn'));
element('enabled').addEventListener('change', (event) => change('enabled', { value: event.target.checked }));
element('see-through').addEventListener('change', (event) => change('seeThrough', { value: event.target.checked }));
element('opacity').addEventListener('input', () => showOpacity());
element('opacity').addEventListener('change', () => change('opacity', { value: Number(element('opacity').value) }));
element('fit').addEventListener('change', (event) => change('fit', { value: event.target.value }));
element('rotate').addEventListener('change', (event) => change('rotate', { value: event.target.checked }));
element('interval').addEventListener('input', () => showInterval());
element('interval').addEventListener('change', () => change('interval', { value: ROTATION_STOPS[Number(element('interval').value)] }));

const addTypedUrl = () => {
  pendingUrl = element('url').value.trim();
  if (pendingUrl) change('add', { url: pendingUrl });
};
// The text field submits the form on Enter itself.
element('url-form').addEventListener('submit', (event) => { event.preventDefault(); addTypedUrl(); });
element('add-url').addEventListener('click', addTypedUrl);

// Uploads go to the extension as bytes, which it checks and saves for every workspace.
async function upload(files) {
  const images = [...files];
  if (!images.length) return;
  const tooLarge = images.filter((file) => file.size > MAX_FILE_BYTES);
  if (tooLarge.length) {
    showStatus(`Over ${MAX_FILE_BYTES / 2 ** 20} MB: ${tooLarge.map((file) => file.name).join(', ')}`, true);
    return;
  }
  showStatus(images.length === 1 ? `Uploading ${images[0].name}…` : `Uploading ${images.length} images…`);
  for (const file of images) toExtension({ type: 'upload', area, name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
}
element('upload').addEventListener('click', () => element('file').click());
element('file').addEventListener('change', async (event) => {
  await upload(event.target.files);
  event.target.value = '';
});
// Files dragged from the desktop or Finder onto the pane are uploaded to the area being edited.
const dragsFiles = (event) => event.dataTransfer?.types?.includes('Files');
document.addEventListener('dragover', (event) => {
  if (!dragsFiles(event)) return;
  event.preventDefault();
  document.body.classList.add('dropping');
});
document.addEventListener('dragleave', (event) => { if (!event.relatedTarget) document.body.classList.remove('dropping'); });
document.addEventListener('drop', (event) => {
  document.body.classList.remove('dropping');
  if (!dragsFiles(event)) return;
  event.preventDefault();
  upload(event.dataTransfer.files);
});

function showOpacity() {
  paintSlider(element('opacity'));
  setIfChanged(element('opacity-value'), 'textContent', `${Math.round(Number(element('opacity').value) * 100)}%`);
}
function showInterval() {
  paintSlider(element('interval'));
  setIfChanged(element('interval-value'), 'textContent', formatInterval(ROTATION_STOPS[Number(element('interval').value)]));
}

function iconButton(icon, label, onClick) {
  const button = document.createElement('vscode-toolbar-button');
  button.icon = icon;
  button.label = button.title = label;
  button.addEventListener('click', (event) => {
    // A button inside a row doesn't also pick that row.
    event.stopPropagation();
    onClick();
  });
  return button;
}

// A list row: the image's name, and its save and remove buttons on hover. Clicking a row shows that
// image; the row the page is showing is marked as selected.
function imageRow(image, index, rowFailures, selected, current, own) {
  const failure = rowFailures.find((entry) => sameImage(entry.image, image));
  const row = document.createElement('li');
  row.tabIndex = 0;
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', String(index === selected));
  // Picking the row on screen still makes it current, so rotation goes on from it.
  const pick = () => { if (index !== selected || index !== current) change('current', { index }); };
  row.addEventListener('click', pick);
  row.addEventListener('keydown', (event) => { if (event.key === 'Enter' && event.target === row) pick(); });
  const name = document.createElement('span');
  name.className = failure ? 'name failed' : 'name';
  name.textContent = imageLabel(image);
  name.title = [image.saved ? `Saved: ${image.saved}` : '', image.url ?? '', failure ? `Couldn't load: ${failure.message}` : ''].filter(Boolean).join('\n');
  const actions = document.createElement('span');
  actions.className = 'actions';
  if (!image.saved) actions.append(iconButton('save', 'Save for every workspace', () => change('save', { index })));
  if (own) actions.append(iconButton('globe', 'Add to the default list too', () => change('addToDefault', { index })));
  actions.append(iconButton('close', own ? 'Remove from this workspace\'s list' : 'Remove from this area', () => change('remove', { index })));
  row.append(name, actions);
  return row;
}

function render() {
  if (!state) return;
  const group = state.areas[area];
  setIfChanged(element('enabled'), 'checked', state.enabled);
  setIfChanged(element('see-through'), 'checked', state.seeThrough);
  setIfChanged(element('own'), 'checked', group.own);
  setIfChanged(element('own'), 'disabled', !state.workspace);
  setIfChanged(element('reset-own'), 'disabled', !group.own);
  const ownHelp = !state.workspace ? 'Open a folder to give it its own images.'
    : group.own ? 'This folder shows its own list here. The globe on a row adds that image to the default list too.'
      : 'This area shows the default list, which every window shares. Turn this on to give this folder its own.';
  setIfChanged(element('own-help'), 'textContent', ownHelp);
  if (document.activeElement !== element('opacity')) setIfChanged(element('opacity'), 'value', String(group.opacity));
  showOpacity();
  if (pendingUrl && group.images.some((image) => image.url === pendingUrl)) {
    pendingUrl = '';
    element('url').value = '';
  }
  const rowFailures = allFailures();
  const shownIndex = group.images.findIndex((image) => sameImage(image, sources[showing[area]]));
  const selected = shownIndex >= 0 ? shownIndex : group.current;
  const key = JSON.stringify([area, group.own, group.images, group.current, selected, rowFailures]);
  if (key !== renderedList) {
    renderedList = key;
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = 'No images in this area';
    element('image-list').replaceChildren(...(group.images.length ? group.images.map((image, index) => imageRow(image, index, rowFailures, selected, group.current, group.own)) : [empty]));
  }
  setIfChanged(element('fit'), 'value', group.fit);
  setIfChanged(element('rotate'), 'checked', group.rotate);
  setIfChanged(element('interval'), 'disabled', !group.rotate);
  if (document.activeElement !== element('interval')) setIfChanged(element('interval'), 'value', String(rotationStopIndex(group.interval)));
  showInterval();
}

window.addEventListener('message', (event) => {
  const message = event.data;
  // The page reports the video files this browser can't play, and the file each area shows.
  if (event.source === window.top && message?.source === PAGE_SOURCE) {
    stopGreeting();
    unplayable = Array.isArray(message.unplayable) ? message.unplayable : [];
    showing = message.showing && typeof message.showing === 'object' ? message.showing : {};
    const names = unplayable.filter((file) => sources[file]).map((file) => imageLabel(sources[file]));
    // The page reports again on each rotation; the status only changes with the list.
    const text = names.length ? `Can't play ${names.join(', ')} in this browser. Use an H.264 MP4 or a WebM.` : '';
    if (text && text !== element('status').textContent) showStatus(text, true);
    render();
    return;
  }
  // The extension's messages come from the webview host frame, this frame's real parent.
  if (!isChildFrame(event.source, window)) return;
  if (message?.type === 'state') {
    state = message.state;
    failures = message.failures ?? [];
    sources = message.sources ?? {};
    render();
    // The layers hold file names and display values only, so they can go to the page without knowing its origin.
    window.top.postMessage({ source: PANE_SOURCE, layers: message.layers }, '*');
  }
  // The extension's page script, which this adds to the page if workbench.html didn't load it.
  // The script reads layers.json itself when it starts, so the layers needn't wait for it.
  if (message?.type === 'pageScript') {
    const added = addPageScript(message.path);
    if (added === 'outdated') showStatus(outdatedNote('Background Images'));
    toExtension(pageScriptReport(added));
    // In VS Code Web and the desktop app the pane can't see the page, so it asks. The hello carries
    // nothing; a page that runs the script answers with what it shows.
    stopGreeting();
    if (added === 'unreachable') stopGreeting = greetPage(() => window.top.postMessage({ source: PANE_SOURCE, action: 'hello' }, '*'), () => toExtension(PAGE_SILENT));
  }
  if (message?.type === 'uploaded') showStatus(message.error ? `Couldn't upload ${message.name}: ${message.error}` : '', Boolean(message.error));
});

toExtension({ type: 'ready' });
