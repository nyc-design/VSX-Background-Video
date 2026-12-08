import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROTATION_STOPS, formatInterval, rotationStopIndex } from '../../extensions/background-images/src/common.js';

test('rotation intervals read naturally and the slider snaps to the nearest stop', () => {
  assert.deepEqual([10, 120, 900, 3600].map(formatInterval), ['10 s', '2 min', '15 min', '1 h']);
  assert.equal(ROTATION_STOPS[rotationStopIndex(290)], 300);
  assert.equal(ROTATION_STOPS[rotationStopIndex(5)], 10);
  assert.equal(ROTATION_STOPS[rotationStopIndex(99999)], 3600);
});
