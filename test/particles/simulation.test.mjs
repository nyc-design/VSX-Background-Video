// The particles' motion, mouse reactions, drawing and frame pacing (simulation.js), run as they are in the worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS } from '../../extensions/background-particles/src/common.js';
import { createFramePacer, createParticles } from '../../extensions/background-particles/src/simulation.js';

// A repeatable Math.random stand-in (mulberry32).
function seededRandom(seed = 1) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

// A 2D context that counts what was drawn.
function recordingContext() {
  const drawn = { strokes: 0, fills: 0, lines: 0, dots: 0, clears: 0 };
  return {
    drawn,
    clearRect() { drawn.clears += 1; },
    beginPath() {},
    moveTo() {},
    lineTo() { drawn.lines += 1; },
    arc() { drawn.dots += 1; },
    stroke() { drawn.strokes += 1; },
    fill() { drawn.fills += 1; },
  };
}

function particlesFor(config, { width = 1920, height = 1080 } = {}) {
  const particles = createParticles({ random: seededRandom() });
  particles.resize(width, height);
  particles.configure({ ...DEFAULTS, ...config });
  return particles;
}
const distanceTo = (point) => (p) => Math.hypot(p.x - point.x, p.y - point.y);

test('the count follows the effect, the amount and the window\'s area, and keeps moving particles on a change', () => {
  const particles = particlesFor({ effect: 'links' });
  assert.equal(particles.count, 80);
  const first = particles.particles[0];
  particles.configure({ ...DEFAULTS, amount: 2 });
  assert.equal(particles.count, 160);
  assert.equal(particles.particles[0], first);
  particles.resize(960, 1080);
  assert.equal(particles.count, 80);
  particles.configure({ ...DEFAULTS, effect: 'snow' });
  assert.equal(particles.count, 60);
  assert.notEqual(particles.particles[0], first);
});

test('a step moves the particles at the same pace at any frame rate, and a gap moves them two frames\' worth', () => {
  const at60 = particlesFor({});
  const at120 = particlesFor({});
  for (let frame = 0; frame < 60; frame += 1) at60.step(1 / 60);
  for (let frame = 0; frame < 120; frame += 1) at120.step(1 / 120);
  at60.particles.forEach((p, index) => {
    assert.ok(Math.abs(p.x - at120.particles[index].x) < 1e-6);
  });
  const stalled = particlesFor({});
  const capped = particlesFor({});
  // A hidden tab or another window in front stops the frames for seconds; the first one after it doesn't jump.
  stalled.step(5);
  capped.step(2 / 60);
  assert.deepEqual(stalled.particles.map((p) => p.x), capped.particles.map((p) => p.x));
});

test('particles leaving one side come back on the other, and snow comes back at the top', () => {
  const particles = particlesFor({ effect: 'snow' });
  for (let frame = 0; frame < 2000; frame += 1) particles.step(1 / 60);
  for (const p of particles.particles) {
    assert.ok(p.x >= -p.size && p.x <= 1920 + p.size);
    assert.ok(p.y >= -p.size && p.y <= 1080 + p.size);
  }
});

test('push away clears a circle around the pointer, pull in gathers particles towards it', () => {
  const pointer = { x: 960, y: 540 };
  const pushed = particlesFor({ mouse: 'repulse', amount: 3, speed: 0.25 });
  pushed.point(pointer.x, pointer.y);
  for (let frame = 0; frame < 30; frame += 1) pushed.step(1 / 60);
  assert.equal(pushed.particles.filter((p) => distanceTo(pointer)(p) < 90).length, 0);

  const pulled = particlesFor({ mouse: 'attract' });
  const near = (particles) => particles.particles.filter((p) => distanceTo(pointer)(p) < 100).length;
  const before = near(pulled);
  pulled.point(pointer.x, pointer.y);
  for (let frame = 0; frame < 120; frame += 1) pulled.step(1 / 60);
  assert.ok(near(pulled) > before);
});

test('grow swells particles near the pointer and lets them shrink back once it leaves', () => {
  const particles = particlesFor({ mouse: 'bubble', amount: 3 });
  particles.point(960, 540);
  for (let frame = 0; frame < 15; frame += 1) particles.step(1 / 60);
  assert.ok(particles.particles.some((p) => p.grown > 0.5));
  particles.point(null, null);
  for (let frame = 0; frame < 120; frame += 1) particles.step(1 / 60);
  assert.ok(particles.particles.every((p) => p.grown < 0.01));
});

test('draw strokes one path per opacity step, links only for the constellation, and grab lines only near the pointer', () => {
  const links = recordingContext();
  const constellation = particlesFor({ amount: 3 });
  constellation.draw(links);
  assert.equal(links.drawn.dots, constellation.count);
  assert.ok(links.drawn.lines > 0);
  assert.ok(links.drawn.strokes <= 20 && links.drawn.fills <= 20);

  const snow = recordingContext();
  particlesFor({ effect: 'snow', mouse: 'grab' }).draw(snow);
  assert.equal(snow.drawn.lines, 0);
  const grabbed = recordingContext();
  const grabbing = particlesFor({ effect: 'snow', mouse: 'grab' });
  grabbing.point(960, 540);
  grabbing.draw(grabbed);
  assert.equal(grabbed.drawn.lines, grabbing.particles.filter((p) => distanceTo({ x: 960, y: 540 })(p) < 180).length);
});

test('the constellation\'s grid finds exactly the pairs a full comparison finds', () => {
  const particles = particlesFor({ amount: 3 });
  for (let frame = 0; frame < 30; frame += 1) particles.step(1 / 60);
  // A pair whose line opacity rounds to the lowest of 20 steps (none) isn't drawn.
  const drawnOpacity = (distance) => Math.round(0.35 * (1 - distance / 140) * 20) >= 1;
  let pairs = 0;
  const all = particles.particles;
  for (let first = 0; first < all.length; first += 1) {
    for (let second = first + 1; second < all.length; second += 1) {
      const distance = Math.hypot(all[first].x - all[second].x, all[first].y - all[second].y);
      if (distance < 140 && drawnOpacity(distance)) pairs += 1;
    }
  }
  const context = recordingContext();
  particles.draw(context);
  assert.ok(pairs > 100);
  assert.equal(context.drawn.lines, pairs);
});

// The frames drawn out of frames at interval ms, with jitter ms of random lateness, for frameRate.
function framesDrawn(interval, frameRate, { count = 1200, jitter = 0 } = {}) {
  const pacer = createFramePacer();
  const random = seededRandom(7);
  let drawn = 0;
  for (let frame = 0; frame < count; frame += 1) if (pacer.next(frame * interval + random() * jitter, frameRate) !== null) drawn += 1;
  return drawn;
}

test('the pacer draws every frame at the display rate, and a steady share of them under a cap', () => {
  assert.equal(framesDrawn(1000 / 120, 0), 1200);
  // 60 fps on 120 Hz: every second frame, even with a millisecond of jitter.
  assert.equal(framesDrawn(1000 / 120, 60, { jitter: 1 }), 600);
  assert.equal(framesDrawn(1000 / 60, 60, { jitter: 1 }), 1200);
  assert.equal(framesDrawn(1000 / 60, 30, { jitter: 1 }), 600);
  // 60 fps on 144 Hz averages about 60 a second (144 isn't a multiple of 60, and early frames count); a
  // display a little faster than 60 Hz drops nothing.
  const at144 = framesDrawn(1000 / 144, 60, { count: 1440 });
  assert.ok(at144 >= 595 && at144 <= 620, `${at144} frames in 10 s`);
  assert.equal(framesDrawn(1000 / 60.5, 60), 1200);
});

test('the pacer draws the first frame after a gap at once, under a cap too', () => {
  const pacer = createFramePacer();
  assert.equal(pacer.next(0, 60), 0);
  assert.equal(pacer.next(1000 / 60, 60), 1 / 60);
  assert.equal(pacer.next(5000, 60), (5000 - 1000 / 60) / 1000);
  assert.equal(pacer.next(5000 + 1000 / 120, 60), null);
  assert.notEqual(pacer.next(5000 + 1000 / 60, 60), null);
});
