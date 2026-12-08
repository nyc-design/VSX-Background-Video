import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

// The stage's see-through calls, e.g. [true, ['editor', 'sidebar']].
const calls = [];
mock.module(new URL('../../shared/page/see-through.js', import.meta.url).href, {
  namedExports: { setSeeThrough: (enabled, covered = new Set()) => calls.push([enabled, [...covered].sort()]) },
});

// Just enough page for the stage: its listeners, localStorage, and the root's classes.
const listeners = {};
const storage = new Map();
const element = () => ({ style: {}, setAttribute() {}, remove() {} });
const rootClasses = new Set();
const dispatched = [];
globalThis.window = { addEventListener: (type, listener) => { (listeners[type] ??= []).push(listener); }, dispatchEvent: (event) => dispatched.push(event.type) };
globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
globalThis.document = {
  head: { append() {} },
  body: { style: { background: '' }, append() {} },
  createElement: element,
  documentElement: { classList: { toggle: (name, on) => (on ? rootClasses.add(name) : rootClasses.delete(name)), remove: (name) => rootClasses.delete(name) } },
};
const { joinStage } = await import('../../shared/page/stage.js');

const press = (code, modifiers = {}) => {
  const event = { code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, preventDefault() {}, stopImmediatePropagation() {}, ...modifiers };
  for (const listener of listeners.keydown) listener(event);
};

test('the stage merges what the video and the images cover', () => {
  const video = joinStage('video');
  const images = joinStage('images');
  images.update({ behind: true, covered: new Set(['sidebar']) });
  video.update({ behind: true, covered: new Set(['editor']) });
  assert.deepEqual(calls.at(-1), [true, ['editor', 'sidebar']]);
  assert.equal(document.body.style.background, '#000');

  // A video playing over the UI covers nothing behind it.
  video.update({ behind: false, covered: new Set(['editor']) });
  assert.deepEqual(calls.at(-1), [true, ['sidebar']]);
  images.update({ behind: false, covered: new Set() });
  assert.deepEqual(calls.at(-1), [false, []]);
  assert.equal(document.body.style.background, '');
});

test('Ctrl+Alt+H hides every picture and the see-through, remembers it, and shows them again', () => {
  const images = joinStage('images');
  images.update({ behind: true, covered: new Set(['editor']) });
  press('KeyH', { ctrlKey: true, shiftKey: true });
  assert.equal(rootClasses.size, 0, 'other modifiers do nothing');

  press('KeyH', { ctrlKey: true, altKey: true });
  assert.deepEqual(calls.at(-1), [false, []]);
  assert.equal(document.body.style.background, '');
  assert.ok(rootClasses.has('background-view-hidden'));
  assert.equal(storage.get('background-view:hidden'), '1');
  assert.equal(images.hidden(), true);
  assert.deepEqual(dispatched, ['background-view:hidden']);
  // Still hidden after a script's next update.
  images.update({ behind: true, covered: new Set(['editor', 'panel']) });
  assert.deepEqual(calls.at(-1), [false, []]);

  // Another window shows them.
  for (const listener of listeners.storage) listener({ key: 'background-view:hidden', newValue: '0' });
  assert.deepEqual(calls.at(-1), [true, ['editor', 'panel']]);
  assert.equal(rootClasses.size, 0);
});
