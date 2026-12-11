// Background Particles view (webview). Each control writes its backgroundParticles.* setting through the
// extension, which sends back the window's settings. The pane passes them to this window's page; other
// windows read their own file (see page.js).
import '@vscode-elements/elements/dist/vscode-checkbox/index.js';
import '@vscode-elements/elements/dist/vscode-label/index.js';
import '@vscode-elements/elements/dist/vscode-option/index.js';
import '@vscode-elements/elements/dist/vscode-single-select/index.js';
import '@vscode-elements/elements/dist/vscode-toolbar-button/index.js';
import { EFFECTS, FRAME_RATES, MOUSE_MODES, PAGE_SOURCE, PANE_SOURCE, RANGES, effectColor } from './common.js';
import { isChildFrame } from '../../../shared/frames.js';
import { fillSelect, paintSlider, setIfChanged } from '../../../shared/pane/controls.js';
import { PAGE_SILENT, addPageScript, greetPage, outdatedNote, pageScriptReport } from '../../../shared/pane/page-script.js';

const vscode = acquireVsCodeApi();
// The controls are vscode-elements components, whose properties (value, checked) HTMLElement lacks.
/** @type {(id: string) => any} */
const element = (id) => document.getElementById(id);
const toExtension = (message) => vscode.postMessage(message);
const setting = (key, value) => toExtension({ type: 'setting', key, value });

// The extension's last settings, e.g. { show: true, effect: 'links', amount: 1, color: '', ... }.
let config = null;
// Whether this workspace shows its own look, and whether a folder is open, so it can have one.
let own = false;
let workspace = false;
// Stops the hellos to a page the pane couldn't add the script to (see the pageScript message).
let stopGreeting = () => {};

fillSelect(element('effect'), Object.entries(EFFECTS));
fillSelect(element('mouse'), Object.entries(MOUSE_MODES));
fillSelect(element('frame-rate'), Object.entries(FRAME_RATES));
element('show').addEventListener('change', (event) => setting('show', event.target.checked));
element('see-through').addEventListener('change', (event) => setting('seeThrough', event.target.checked));
element('effect').addEventListener('change', (event) => setting('effect', event.target.value));
element('mouse').addEventListener('change', (event) => setting('mouse', event.target.value));
element('frame-rate').addEventListener('change', (event) => setting('frameRate', Number(event.target.value)));
// The picker sends input while it is dragged and change once it closes, which is when the setting is written.
element('color').addEventListener('change', (event) => setting('color', event.target.value));
element('reset-color').addEventListener('click', () => setting('color', ''));
element('own').addEventListener('change', (event) => toExtension({ type: 'own', value: event.target.checked }));
element('reset-own').addEventListener('click', () => toExtension({ type: 'resetOwn' }));

// Each slider shows its value as a percentage while it moves, and writes the setting when let go.
const SLIDERS = Object.keys(RANGES);
const showSlider = (key) => {
  paintSlider(element(key));
  setIfChanged(element(`${key}-value`), 'textContent', `${Math.round(Number(element(key).value) * 100)}%`);
};
for (const key of SLIDERS) {
  [element(key).min, element(key).max] = RANGES[key].map(String);
  element(key).addEventListener('input', () => showSlider(key));
  element(key).addEventListener('change', () => setting(key, Number(element(key).value)));
}

function render() {
  if (!config) return;
  setIfChanged(element('show'), 'checked', config.show);
  setIfChanged(element('see-through'), 'checked', config.seeThrough);
  setIfChanged(element('effect'), 'value', config.effect);
  setIfChanged(element('mouse'), 'value', config.mouse);
  setIfChanged(element('frame-rate'), 'value', String(config.frameRate));
  for (const key of SLIDERS) {
    if (document.activeElement !== element(key)) setIfChanged(element(key), 'value', String(config[key]));
    showSlider(key);
  }
  setIfChanged(element('color'), 'value', config.color || effectColor(config.effect));
  setIfChanged(element('reset-color'), 'hidden', !config.color);
  setIfChanged(element('own'), 'checked', own);
  setIfChanged(element('own'), 'disabled', !workspace);
  setIfChanged(element('reset-own'), 'hidden', !own);
  setIfChanged(element('own-help'), 'textContent', workspace ? 'Off uses the default settings.' : 'Open a folder first.');
}

window.addEventListener('message', (event) => {
  const message = event.data;
  // The page answers a hello, so it runs the script.
  if (event.source === window.top && message?.source === PAGE_SOURCE) {
    stopGreeting();
    return;
  }
  // The extension's messages come from the webview host frame, this frame's real parent.
  if (!isChildFrame(event.source, window)) return;
  if (message?.type === 'state') {
    ({ config, own, workspace } = message);
    render();
    // The settings hold display values only, so they can go to the page without knowing its origin.
    window.top.postMessage({ source: PANE_SOURCE, config }, '*');
  }
  // The extension's page script, which this adds to the page if workbench.html didn't load it.
  if (message?.type === 'pageScript') {
    const added = addPageScript(message.path);
    if (added === 'outdated') element('status').textContent = outdatedNote('Background Particles');
    toExtension(pageScriptReport(added));
    // In VS Code Web and the desktop app the pane can't see the page, so it asks.
    stopGreeting();
    if (added === 'unreachable') stopGreeting = greetPage(() => window.top.postMessage({ source: PANE_SOURCE, action: 'hello' }, '*'), () => toExtension(PAGE_SILENT));
  }
});

toExtension({ type: 'ready' });
