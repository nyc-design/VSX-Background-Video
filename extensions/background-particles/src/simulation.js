// The particles' motion, mouse reactions and drawing, with no page or worker in it, so the tests run it as it is.
// Positions and distances are CSS pixels, and speeds are pixels per 60th of a second, so an effect moves
// at the same pace at any frame rate.
import { EFFECT_PARTICLES } from './common.js';

// The window size an effect's count is for; a window twice as big gets twice the particles.
const DENSITY_AREA = 1920 * 1080;
// Constellation joins two particles closer than this, with a line that fades out towards it.
const LINK_DISTANCE = 140;
const LINK_OPACITY = 0.35;
// How far each mouse reaction reaches from the pointer, and how strongly it acts.
const MOUSE = {
  repulse: { distance: 110 },
  attract: { distance: 200, speed: 3 },
  grab: { distance: 180, opacity: 0.5 },
  bubble: { distance: 160, size: 6 },
};
// Each 60th of a second, a pushed particle covers this share of its way out of the pointer's circle.
const REPULSE_EASE = 0.2;
// Attraction stops this close to the pointer, so the particles gather around it rather than on one point.
const ATTRACT_STOP = 4;
// A particle grows near the pointer, and shrinks back after it, at this rate a second (exponential easing).
const BUBBLE_RATE = 8;
// A twinkle of 1 sweeps this much opacity a second.
const TWINKLE_PER_SECOND = 0.6;
// A longer step (after a stall or a hidden tab) moves the particles only this far, so they don't jump.
const MAX_STEP_SECONDS = 0.1;
// Opacities are drawn in this many steps, so a frame strokes one path per step instead of one per line.
const ALPHA_STEPS = 20;

const between = (random, [low, high]) => low + random() * (high - low);
const alphaStep = (alpha) => Math.round(Math.min(1, Math.max(0, alpha)) * ALPHA_STEPS);
// The links' grid cells hold a particle's index under one number, e.g. cell (2, 5) → 2 + 5 * CELL_ROW.
const CELL_ROW = 1 << 16;

// The particles for normalized settings (common.js), which resize, configure and point keep up to date.
// random is Math.random outside the tests.
export function createParticles({ random = Math.random } = {}) {
  let config = null;
  let effect = null;
  let width = 0;
  let height = 0;
  // The pointer in CSS pixels, or null while it is outside the page (or over an extension's pane).
  let pointer = null;
  let particles = [];
  // Reused every frame, so drawing makes no garbage: flat x, y lists per opacity step.
  const lineSteps = Array.from({ length: ALPHA_STEPS + 1 }, () => []);
  const dotSteps = Array.from({ length: ALPHA_STEPS + 1 }, () => []);

  function spawn() {
    const pace = effect.speed * between(random, [0.3, 1]);
    const angle = random() * 2 * Math.PI;
    return {
      x: random() * width,
      y: random() * height,
      // Snow falls with a little drift; the other effects wander in any direction.
      vx: effect.falls ? effect.speed * (random() - 0.5) * 0.5 : Math.cos(angle) * pace,
      vy: effect.falls ? effect.speed * between(random, [0.5, 1]) : Math.sin(angle) * pace,
      size: between(random, effect.size),
      opacity: between(random, effect.opacity),
      fade: random() < 0.5 ? -1 : 1,
      // How far the bubble reaction has grown the particle, 0 to 1.
      grown: 0,
    };
  }

  // Adds or drops particles to match the window's size and the amount, keeping those already moving.
  function fill() {
    if (!config || !width || !height) return;
    const wanted = Math.round(effect.count * config.amount * (width * height) / DENSITY_AREA);
    while (particles.length < wanted) particles.push(spawn());
    particles.length = wanted;
  }

  // Moves p out of the window on one side back in on the other; snow comes back in at the top somewhere else.
  function wrap(p) {
    const margin = p.size;
    if (effect.falls && p.y > height + margin) {
      p.y = -margin;
      p.x = random() * width;
    }
    if (p.x < -margin) p.x += width + 2 * margin;
    else if (p.x > width + margin) p.x -= width + 2 * margin;
    if (p.y < -margin) p.y += height + 2 * margin;
    else if (p.y > height + margin) p.y -= height + 2 * margin;
  }

  // The pointer's push or pull on p over frames (60ths of a second), and its bubble growth.
  function react(p, frames) {
    let bubbleTarget = 0;
    if (pointer) {
      const dx = p.x - pointer.x;
      const dy = p.y - pointer.y;
      const distance = Math.hypot(dx, dy);
      const mode = MOUSE[config.mouse];
      if (mode && distance < mode.distance && distance > 0) {
        const closeness = 1 - distance / mode.distance;
        if (config.mouse === 'repulse') {
          const push = (mode.distance - distance) * Math.min(1, REPULSE_EASE * frames);
          p.x += (dx / distance) * push;
          p.y += (dy / distance) * push;
        } else if (config.mouse === 'attract' && distance > ATTRACT_STOP) {
          const pull = Math.min(distance - ATTRACT_STOP, closeness * mode.speed * frames);
          p.x -= (dx / distance) * pull;
          p.y -= (dy / distance) * pull;
        } else if (config.mouse === 'bubble') {
          bubbleTarget = closeness;
        }
      }
    }
    if (p.grown || bubbleTarget) p.grown += (bubbleTarget - p.grown) * (1 - Math.exp((-BUBBLE_RATE * frames) / 60));
  }

  // Adds a line for each pair of particles closer than LINK_DISTANCE. A grid of LINK_DISTANCE cells
  // compares each particle with its own and the neighbouring cells only, not with every other particle.
  function addLinks() {
    const cells = new Map();
    for (let index = 0; index < particles.length; index += 1) {
      const p = particles[index];
      const key = Math.floor(p.x / LINK_DISTANCE) + 1 + (Math.floor(p.y / LINK_DISTANCE) + 1) * CELL_ROW;
      const members = cells.get(key);
      if (members) members.push(index);
      else cells.set(key, [index]);
    }
    for (const [key, members] of cells) {
      // Each pair of cells is visited once: a cell, then the ones to its right and below it.
      const neighbours = [key + 1, key + CELL_ROW - 1, key + CELL_ROW, key + CELL_ROW + 1].map((other) => cells.get(other));
      for (let first = 0; first < members.length; first += 1) {
        const a = particles[members[first]];
        for (let second = first + 1; second < members.length; second += 1) addLink(a, particles[members[second]]);
        for (const others of neighbours) for (const other of others ?? []) addLink(a, particles[other]);
      }
    }
  }
  function addLink(a, b) {
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    if (distance < LINK_DISTANCE) lineSteps[alphaStep(LINK_OPACITY * (1 - distance / LINK_DISTANCE))].push(a.x, a.y, b.x, b.y);
  }

  return {
    get count() { return particles.length; },
    get particles() { return particles; },
    configure(next) {
      const effectChanged = next.effect !== config?.effect;
      config = next;
      effect = EFFECT_PARTICLES[config.effect];
      if (effectChanged) particles = [];
      fill();
    },
    resize(nextWidth, nextHeight) {
      width = nextWidth;
      height = nextHeight;
      fill();
    },
    // x, y in CSS pixels, or null when the pointer left.
    point(x, y) {
      pointer = x === null ? null : { x, y };
    },
    step(seconds) {
      if (!config) return;
      const frames = Math.min(seconds, MAX_STEP_SECONDS) * 60;
      const pace = config.speed * frames;
      const [low, high] = effect.opacity;
      for (const p of particles) {
        p.x += p.vx * pace;
        p.y += p.vy * pace;
        if (effect.twinkle) {
          p.opacity += (p.fade * effect.twinkle * TWINKLE_PER_SECOND * frames) / 60;
          if (p.opacity < low || p.opacity > high) {
            p.opacity = Math.min(high, Math.max(low, p.opacity));
            p.fade = -p.fade;
          }
        }
        react(p, frames);
        wrap(p);
      }
    },
    // Draws the particles on context, a 2D context already scaled to CSS pixels.
    draw(context) {
      context.clearRect(0, 0, width, height);
      if (!config) return;
      const color = config.color || effect.color;
      for (const step of lineSteps) step.length = 0;
      for (const step of dotSteps) step.length = 0;
      if (effect.links) addLinks();
      const grab = config.mouse === 'grab' && pointer ? MOUSE.grab : null;
      const { size: bubbleSize } = MOUSE.bubble;
      for (const p of particles) {
        const radius = p.grown ? p.size + Math.max(0, bubbleSize - p.size) * p.grown : p.size;
        const alpha = p.grown ? p.opacity + (1 - p.opacity) * p.grown : p.opacity;
        dotSteps[alphaStep(alpha)].push(p.x, p.y, radius);
        if (grab) {
          const distance = Math.hypot(p.x - pointer.x, p.y - pointer.y);
          if (distance < grab.distance) lineSteps[alphaStep(grab.opacity * (1 - distance / grab.distance))].push(pointer.x, pointer.y, p.x, p.y);
        }
      }
      context.fillStyle = color;
      context.strokeStyle = color;
      context.lineWidth = 1;
      for (let step = 1; step <= ALPHA_STEPS; step += 1) {
        const lines = lineSteps[step];
        if (!lines.length) continue;
        context.globalAlpha = step / ALPHA_STEPS;
        context.beginPath();
        for (let index = 0; index < lines.length; index += 4) {
          context.moveTo(lines[index], lines[index + 1]);
          context.lineTo(lines[index + 2], lines[index + 3]);
        }
        context.stroke();
      }
      for (let step = 1; step <= ALPHA_STEPS; step += 1) {
        const dots = dotSteps[step];
        if (!dots.length) continue;
        context.globalAlpha = step / ALPHA_STEPS;
        context.beginPath();
        for (let index = 0; index < dots.length; index += 3) {
          context.moveTo(dots[index] + dots[index + 2], dots[index + 1]);
          context.arc(dots[index], dots[index + 1], dots[index + 2], 0, 2 * Math.PI);
        }
        context.fill();
      }
      context.globalAlpha = 1;
    },
  };
}

// A frame that comes up to this share of its interval early still counts, because frame times jitter.
const EARLY_SHARE = 0.1;
// Picks the animation frames to draw for a frame rate, where 0 draws every frame the browser offers.
// next(now) gives the seconds since the last frame drawn, or null to skip the frame at now (ms).
// e.g. at 60 fps on a 120 Hz display every second frame is drawn, and on a 144 Hz one 60 a second on average.
export function createFramePacer() {
  let drawnAt = null;
  // When the frame drawn last was due. It never runs ahead of the frames drawn, so a display a little
  // faster than the rate draws every frame rather than dropping one now and then.
  let dueAt = 0;
  return {
    next(now, frameRate) {
      if (drawnAt === null) {
        drawnAt = dueAt = now;
        return 0;
      }
      const interval = frameRate ? 1000 / frameRate : 0;
      if (now - dueAt < interval * (1 - EARLY_SHARE)) return null;
      dueAt = now - dueAt < 2 * interval ? Math.min(now, dueAt + interval) : now;
      const seconds = (now - drawnAt) / 1000;
      drawnAt = now;
      return seconds;
    },
    // Starts counting again, as after a hidden tab.
    reset() {
      drawnAt = null;
    },
  };
}
