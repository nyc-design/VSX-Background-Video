import { afterEach, before, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { bundlePane, loadPane as loadPaneScript } from '../support/fake-pane.mjs';

const repoRoot = new URL('../../extensions/background-images/', import.meta.url).pathname;
let paneScript;
before(async () => { paneScript = await bundlePane(`${repoRoot}src/pane.js`); });
beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 }));
afterEach(() => mock.timers.reset());

const group = (images = [], fit = 'cover', opacity = 0.4, own = false) => ({ own, images, current: 0, opacity, fit, rotate: false, interval: 300 });
const STATE = {
  enabled: true,
  seeThrough: false,
  workspace: true,
  areas: { fullscreen: group(), editor: group([{ url: 'https://img.example.com/a/sunset.jpg' }, { saved: 'loop.mp4' }], 'contain', 0.9), sidebar: group(), auxiliarybar: group(), panel: group() },
};
const LAYERS = { seeThrough: false, areas: { editor: { files: ['3f9c0a1be2d47781.jpg', '0123456789abcdef.mp4'], opacity: 0.9, fit: 'contain', rotate: false, interval: 300 } } };
const SOURCES = { '3f9c0a1be2d47781.jpg': STATE.areas.editor.images[0], '0123456789abcdef.mp4': STATE.areas.editor.images[1] };

test('the extension\'s layers go to this window\'s page, and a stranger\'s state is ignored', () => {
  const pane = loadPaneScript(paneScript);
  assert.deepEqual(pane.toExtension, [{ type: 'ready' }]);
  pane.fromExtension({ type: 'state', state: STATE, layers: LAYERS }, { length: 0 });
  assert.deepEqual(pane.toTop, []);
  pane.fromExtension({ type: 'state', state: STATE, layers: LAYERS });
  assert.deepEqual(pane.toTop, [{ message: { source: 'background-images-pane', layers: LAYERS }, targetOrigin: '*' }]);
});

test('the area picker shows that area\'s images, opacity and fit, and changes go to that area', () => {
  const pane = loadPaneScript(paneScript);
  pane.fromExtension({ type: 'state', state: STATE, layers: LAYERS });
  assert.equal(pane.element('see-through').checked, false);
  assert.equal(pane.element('fit').value, 'cover');
  assert.equal(pane.element('opacity').value, '0.4');
  pane.element('area').value = 'editor';
  pane.element('area').dispatch('change');
  assert.equal(pane.element('fit').value, 'contain');
  assert.equal(pane.element('opacity').value, '0.9');
  const rows = pane.element('image-list').children;
  assert.deepEqual(rows.map((row) => row.children[0].textContent), ['sunset.jpg', 'loop.mp4']);
  // Only the URL image has a Save button.
  assert.deepEqual(rows.map((row) => row.children[1].children.length), [2, 1]);
  pane.element('fit').dispatch('change', { target: { value: 'cover' } });
  assert.deepEqual(pane.toExtension.at(-1), { type: 'change', action: 'fit', area: 'editor', value: 'cover' });
});

test('an uploaded file goes to the extension as bytes for the area being edited', async () => {
  const pane = loadPaneScript(paneScript);
  pane.fromExtension({ type: 'state', state: STATE, layers: LAYERS });
  pane.element('area').value = 'panel';
  pane.element('area').dispatch('change');
  const file = { name: 'dot.png', size: 3, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
  pane.element('file').dispatch('change', { target: { files: [file], value: 'dot.png' } });
  await new Promise((resolve) => setImmediate(resolve));
  const upload = pane.toExtension.at(-1);
  assert.deepEqual({ ...upload, bytes: [...upload.bytes] }, { type: 'upload', area: 'panel', name: 'dot.png', bytes: [1, 2, 3] });

  pane.element('file').dispatch('change', { target: { files: [{ name: 'huge.png', size: 2 ** 30 }], value: 'huge.png' } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pane.toExtension.at(-1), upload, 'a file over the limit is not sent');
  assert.match(pane.element('status').textContent, /Over 50 MB: huge.png/);
});

test('a video the page can\'t play is marked in its row, and only the page may say so', () => {
  const pane = loadPaneScript(paneScript);
  pane.fromExtension({ type: 'state', state: STATE, layers: LAYERS, sources: SOURCES });
  pane.element('area').value = 'editor';
  pane.element('area').dispatch('change');
  const report = { data: { source: 'background-images-page', unplayable: ['0123456789abcdef.mp4'] } };
  pane.raw({ ...report, source: { length: 0 } });
  assert.equal(pane.element('image-list').children[1].children[0].className, 'name');
  pane.raw({ ...report, source: pane.top });
  assert.equal(pane.element('image-list').children[1].children[0].className, 'name failed');
  assert.match(pane.element('status').textContent, /Can't play loop.mp4 in this browser/);
});

test('the highlighted row follows the image the page shows, e.g. when the area rotates', () => {
  const pane = loadPaneScript(paneScript);
  pane.fromExtension({ type: 'state', state: STATE, layers: LAYERS, sources: SOURCES });
  pane.element('area').value = 'editor';
  pane.element('area').dispatch('change');
  const selectedRows = () => pane.element('image-list').children.map((row) => row.attributes['aria-selected']);
  assert.deepEqual(selectedRows(), ['true', 'false'], 'the current image until the page says otherwise');
  pane.raw({ data: { source: 'background-images-page', unplayable: [], showing: { editor: '0123456789abcdef.mp4' } }, source: pane.top });
  assert.deepEqual(selectedRows(), ['false', 'true']);
  // Clicking the row on screen makes it the current one, so rotation goes on from it.
  pane.element('image-list').children[1].dispatch('click');
  assert.deepEqual(pane.toExtension.at(-1), { type: 'change', action: 'current', area: 'editor', index: 1 });
});

test('an area can show the folder\'s own images, and a row of them can join the default list', () => {
  const pane = loadPaneScript(paneScript);
  pane.fromExtension({ type: 'state', state: STATE, layers: LAYERS });
  assert.equal(pane.element('own').checked, false);
  assert.equal(pane.element('own').disabled, false);
  assert.equal(pane.element('reset-own').disabled, true);
  pane.element('own').dispatch('change', { target: { checked: true } });
  assert.deepEqual(pane.toExtension.at(-1), { type: 'change', action: 'own', area: 'fullscreen', value: true });

  const own = { ...STATE, areas: { ...STATE.areas, fullscreen: group([{ saved: 'dot.png' }], 'cover', 0.4, true) } };
  pane.fromExtension({ type: 'state', state: own, layers: LAYERS });
  assert.equal(pane.element('own').checked, true);
  assert.equal(pane.element('reset-own').disabled, false);
  pane.element('reset-own').dispatch('click');
  assert.deepEqual(pane.toExtension.at(-1), { type: 'change', action: 'resetOwn', area: 'fullscreen' });
  const buttons = pane.element('image-list').children[0].children[1].children;
  assert.deepEqual(buttons.map((button) => button.label), ['Add to the default list too', 'Remove from this workspace\'s list']);
  buttons[0].dispatch('click', { stopPropagation() {} });
  assert.deepEqual(pane.toExtension.at(-1), { type: 'change', action: 'addToDefault', area: 'fullscreen', index: 0 });

  // A window with no folder has nowhere to keep its own images.
  pane.fromExtension({ type: 'state', state: { ...STATE, workspace: false }, layers: LAYERS });
  assert.equal(pane.element('own').disabled, true);
  assert.match(pane.element('own-help').textContent, /Open a folder/);
});

test('a page the pane can neither add the script to nor hear from is reported, so a reload is offered', () => {
  // VS Code Web and the desktop app: the pane can't read the page's document, so it greets the page.
  const silent = loadPaneScript(paneScript);
  silent.fromExtension({ type: 'pageScript', path: 'background-images/page.js?v=1' });
  assert.deepEqual(silent.toTop.at(-1), { message: { source: 'background-images-pane', action: 'hello' }, targetOrigin: '*' });
  silent.advance(7000);
  assert.equal(silent.toExtension.filter((message) => message.type === 'pageSilent').length, 1);
  assert.deepEqual([...silent.pendingTimers], []);

  // A page that runs the script answers with what it shows, and nothing is reported.
  const running = loadPaneScript(paneScript);
  running.fromExtension({ type: 'pageScript', path: 'background-images/page.js?v=1' });
  running.raw({ data: { source: 'background-images-page', unplayable: [], showing: {} }, source: running.top });
  running.advance(10000);
  assert.equal(running.toExtension.some((message) => message.type === 'pageSilent'), false);
  assert.deepEqual([...running.pendingTimers], []);
});
