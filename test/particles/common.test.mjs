import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, EFFECT_PARTICLES, effectColor, normalizeConfig } from '../../extensions/background-particles/src/common.js';

test('invalid or missing settings fall back to their defaults, and numbers are clamped', () => {
  assert.deepEqual(normalizeConfig(), DEFAULTS);
  assert.deepEqual(normalizeConfig({ show: 'yes', effect: 'rain', mouse: 'explode', amount: 9, speed: -1, opacity: 'x', color: 'red', frameRate: 144 }), { ...DEFAULTS, amount: 3, speed: 0.25 });
  assert.deepEqual(normalizeConfig({ seeThrough: false, effect: 'snow', color: '#FFAA00', frameRate: '60' }), { ...DEFAULTS, seeThrough: false, effect: 'snow', color: '#ffaa00', frameRate: 60 });
});

test('only the constellation joins particles with lines, only snow falls, and fireflies keep their warm color', () => {
  assert.deepEqual(Object.keys(EFFECT_PARTICLES).filter((effect) => EFFECT_PARTICLES[effect].links), ['links']);
  assert.deepEqual(Object.keys(EFFECT_PARTICLES).filter((effect) => EFFECT_PARTICLES[effect].falls), ['snow']);
  assert.equal(effectColor('fireflies'), '#ffd27a');
  assert.equal(effectColor('unknown'), '#ffffff');
});
