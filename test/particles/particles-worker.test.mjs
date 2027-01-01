// The particles' worker (particles-worker.js), run in Node with a stand-in canvas and animation frames.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS } from '../../extensions/background-particles/src/common.js';

test('the particles keep the display\'s scale after the browser restores a lost canvas', async () => {
  let scale = 1;
  const scalesCleared = [];
  const context = {
    setTransform(horizontal) { scale = horizontal; },
    clearRect() { scalesCleared.push(scale); },
    beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, stroke() {}, fill() {},
  };
  const canvas = { width: 0, height: 0, getContext: () => context };
  let nextFrame = null;
  Object.assign(globalThis, { self: globalThis, requestAnimationFrame: (callback) => { nextFrame = callback; } });
  await import('../../extensions/background-particles/src/particles-worker.js');

  globalThis.onmessage({ data: { type: 'start', canvas, size: { width: 1000, height: 600, pixelRatio: 2 }, config: DEFAULTS } });
  assert.deepEqual([canvas.width, canvas.height], [2000, 1200]);
  nextFrame(0);
  // A restored canvas has its default state, so its scale is 1.
  scale = 1;
  nextFrame(20);
  assert.deepEqual(scalesCleared, [2, 2]);
});
