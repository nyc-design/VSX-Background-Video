import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWakeup, formatTime, isChildFrame, withoutCredentials } from '../../extensions/background-video/src/common.js';
import { matchesShortcut, parseShortcut } from '../../extensions/background-video/src/shortcuts.js';

test('formatTime shows hours only when there are some', () => {
  assert.equal(formatTime(125), '2:05');
  assert.equal(formatTime(3725), '1:02:05');
  assert.equal(formatTime(NaN), '0:00');
  assert.equal(formatTime(-3), '0:00');
});

test('withoutCredentials strips user:password and leaves other text alone', () => {
  assert.equal(withoutCredentials('https://neil:secret@dav.example.com/a.mkv'), 'https://dav.example.com/a.mkv');
  assert.equal(withoutCredentials('not a url'), 'not a url');
  assert.equal(withoutCredentials(undefined), '');
});

test('a wakeup resolves every waiter at the next notify, and only then', async () => {
  const wakeup = createWakeup();
  const woken = [];
  wakeup.wait().then(() => woken.push('a'));
  wakeup.wait().then(() => woken.push('b'));
  await Promise.resolve();
  assert.deepEqual(woken, []);
  wakeup.notify();
  await Promise.resolve();
  assert.deepEqual(woken, ['a', 'b']);
});

test('isChildFrame finds a frame among its parent\'s frames', () => {
  const child = {};
  assert.equal(isChildFrame({ length: 2, 0: {}, 1: child }, child), true);
  assert.equal(isChildFrame({ length: 1, 0: {} }, child), false);
  assert.equal(isChildFrame(null, child), false);
});

test('shortcuts match the physical key and exactly the modifiers named', () => {
  const key = (code, modifiers = {}) => ({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...modifiers });
  const togglePlay = parseShortcut('Ctrl+Alt+P');
  assert.equal(matchesShortcut(key('KeyP', { ctrlKey: true, altKey: true }), togglePlay), true);
  assert.equal(matchesShortcut(key('KeyP', { ctrlKey: true, altKey: true, shiftKey: true }), togglePlay), false);
  assert.equal(matchesShortcut(key('Period', { ctrlKey: true, altKey: true }), parseShortcut('ctrl + option + .')), true);
  assert.equal(matchesShortcut(key('ArrowRight', { metaKey: true }), parseShortcut('Cmd+Right')), true);
  assert.equal(matchesShortcut(key('Digit5', { shiftKey: true }), parseShortcut('Shift+5')), true);
  assert.equal(parseShortcut(''), null);
  assert.equal(parseShortcut(undefined), null);
});
