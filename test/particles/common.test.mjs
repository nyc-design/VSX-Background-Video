import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, normalizeConfig, particleOptions } from '../../extensions/background-particles/src/common.js';

test('invalid or missing settings fall back to their defaults, and numbers are clamped', () => {
  assert.deepEqual(normalizeConfig(), DEFAULTS);
  assert.deepEqual(normalizeConfig({ show: 'yes', effect: 'rain', mouse: 'explode', amount: 9, speed: -1, opacity: 'x', color: 'red', frameRate: 144 }), { ...DEFAULTS, amount: 3, speed: 0.25 });
  assert.deepEqual(normalizeConfig({ seeThrough: false, effect: 'snow', color: '#FFAA00', frameRate: '60' }), { ...DEFAULTS, seeThrough: false, effect: 'snow', color: '#ffaa00', frameRate: 60 });
});

test('amount and speed multiply the effect\'s own, and the color reaches particles, links and grab lines', () => {
  const base = particleOptions(DEFAULTS);
  const doubled = particleOptions({ ...DEFAULTS, amount: 2, speed: 2, color: '#ff0000', mouse: 'grab' });
  assert.equal(doubled.particles.number.value, base.particles.number.value * 2);
  assert.equal(doubled.particles.move.speed, base.particles.move.speed * 2);
  assert.equal(doubled.particles.paint.fill.color.value, '#ff0000');
  assert.equal(doubled.particles.links.color, '#ff0000');
  assert.equal(doubled.interactivity.modes.grab.links.color, '#ff0000');
  assert.deepEqual(doubled.interactivity.events.onHover, { enable: true, mode: 'grab' });
});

test('only the constellation joins particles with lines, and fireflies keep their warm color', () => {
  assert.equal(particleOptions(DEFAULTS).particles.links.enable, true);
  const fireflies = particleOptions({ ...DEFAULTS, effect: 'fireflies' });
  assert.equal(fireflies.particles.links, undefined);
  assert.equal(fireflies.particles.paint.fill.color.value, '#ffd27a');
  assert.equal(particleOptions({ ...DEFAULTS, effect: 'snow' }).particles.move.direction, 'bottom');
});

test('the pointer is followed on the window, never on the layer, and Nothing turns it off', () => {
  const options = particleOptions(DEFAULTS);
  assert.equal(options.interactivity.detectsOn, 'window');
  assert.equal(options.interactivity.events.onClick.enable, false);
  assert.equal(options.pauseOnBlur, false);
  assert.equal(options.fullScreen.enable, false);
  assert.equal(particleOptions({ ...DEFAULTS, mouse: 'none' }).interactivity.events.onHover.enable, false);
});

test('show, see-through and opacity leave the options alone, so changing them doesn\'t restart the particles', () => {
  assert.deepEqual(particleOptions({ ...DEFAULTS, show: false, seeThrough: false, opacity: 0.1 }), particleOptions(DEFAULTS));
});

test('the display rate draws every frame, and a cap sits above its rate so early frames aren\'t dropped', () => {
  assert.equal(particleOptions(DEFAULTS).fpsLimit, 1000);
  assert.equal(particleOptions({ ...DEFAULTS, frameRate: 60 }).fpsLimit, 66);
  assert.equal(particleOptions({ ...DEFAULTS, frameRate: 30 }).fpsLimit, 33);
});
