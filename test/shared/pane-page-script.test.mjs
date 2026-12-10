import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addPageScript, pageScriptReport } from '../../shared/pane/page-script.js';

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
  assert.equal(addPageScript('background-video/player.js?v=abc', top), 'added');
  assert.deepEqual(added, [{ type: 'module', src: `${BASE}background-video/player.js?v=abc` }]);
});

test('leaves a page alone that already runs the script, and tells an older build apart', () => {
  const { top, added } = fakeTop([`${BASE}workbench.js`, `${BASE}background-video/player.js?v=old`]);
  assert.equal(addPageScript('background-video/player.js?v=old', top), 'loaded');
  // After an extension update the page still runs the build it loaded.
  assert.equal(addPageScript('background-video/player.js?v=new', top), 'outdated');
  assert.deepEqual(added, []);
  assert.deepEqual(pageScriptReport('outdated'), { type: 'pageScript', added: true });
  assert.deepEqual(pageScriptReport('unreachable'), { type: 'pageScript', added: false });
});

test('another extension\'s script doesn\'t count', () => {
  const { top, added } = fakeTop([`${BASE}workbench.js`, `${BASE}background-images/page.js?v=1`]);
  assert.equal(addPageScript('background-video/player.js?v=1', top), 'added');
  assert.equal(added.length, 1);
});

test('a page it can\'t read, or one without workbench.js, gets nothing', () => {
  const crossOrigin = { get document() { throw new DOMException('Blocked a frame', 'SecurityError'); } };
  assert.equal(addPageScript('background-video/player.js?v=1', crossOrigin), 'unreachable');
  const { top, added } = fakeTop(['https://example.com/other.js']);
  assert.equal(addPageScript('background-video/player.js?v=1', top), 'unreachable');
  assert.deepEqual(added, []);
});
