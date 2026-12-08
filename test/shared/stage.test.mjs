import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

// The stage's see-through calls, e.g. [true, ['editor', 'sidebar']].
const calls = [];
mock.module(new URL('../../shared/page/see-through.js', import.meta.url).href, {
  namedExports: { setSeeThrough: (enabled, covered = new Set()) => calls.push([enabled, [...covered].sort()]) },
});

// Just enough page for the stage: localStorage and the body's background.
const storage = new Map([['background-view:hidden', '1']]);
globalThis.localStorage = { removeItem: (key) => storage.delete(key) };
globalThis.document = { body: { style: { background: '' } } };
const { joinStage } = await import('../../shared/page/stage.js');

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

test('a newer stage replaces an older one, keeps its states and drops its hidden flag', () => {
  assert.equal(storage.has('background-view:hidden'), false);
  const key = Symbol.for('background-view.stage');
  let disposed = false;
  globalThis[key] = { version: 3, states: new Map([['images', { behind: true, covered: ['panel'] }]]), dispose: () => { disposed = true; } };
  joinStage('video').update({ behind: true, covered: new Set(['editor']) });
  assert.ok(disposed);
  assert.deepEqual(calls.at(-1), [true, ['editor', 'panel']]);
  assert.equal(globalThis[key].version, 4);
});
