import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addPageScript } from '../../shared/pane/page-script.js';

const BASE = 'https://coder.example.com/@neil/ws.main/apps/code-server/stable-1234/static/out/vs/code/browser/workbench/';

// A workbench page's window with these script srcs, recording what gets appended to its head.
function fakeTop(sources) {
  const added = [];
  const document = {
    scripts: sources.map((src) => ({ src })),
    createElement: () => ({}),
    head: { append: (element) => added.push(element) },
  };
  return { top: { document }, added };
}

test('adds the script next to workbench.js, as a module', () => {
  const { top, added } = fakeTop(['', `${BASE}workbench.js`]);
  assert.equal(addPageScript('background-video/player.js?v=abc', top), true);
  assert.deepEqual(added, [{ type: 'module', src: `${BASE}background-video/player.js?v=abc` }]);
});

test('leaves a page alone that already runs the script, whatever its build', () => {
  const { top, added } = fakeTop([`${BASE}workbench.js`, `${BASE}background-video/player.js?v=old`]);
  assert.equal(addPageScript('background-video/player.js?v=new', top), true);
  assert.deepEqual(added, []);
});

test('another extension\'s script doesn\'t count', () => {
  const { top, added } = fakeTop([`${BASE}workbench.js`, `${BASE}background-images/page.js?v=1`]);
  assert.equal(addPageScript('background-video/player.js?v=1', top), true);
  assert.equal(added.length, 1);
});

test('a page it can\'t read, or one without workbench.js, gets nothing', () => {
  const crossOrigin = { get document() { throw new DOMException('Blocked a frame', 'SecurityError'); } };
  assert.equal(addPageScript('background-video/player.js?v=1', crossOrigin), false);
  const { top, added } = fakeTop(['https://example.com/other.js']);
  assert.equal(addPageScript('background-video/player.js?v=1', top), false);
  assert.deepEqual(added, []);
});
