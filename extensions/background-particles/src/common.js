// Shared by the extension host, the side pane (pane.js) and the workbench page (page.js).

// The pane tags what it sends the page, so the page can tell it apart from other messages.
export const PANE_SOURCE = 'background-particles-pane';
// The page tags its answer to the pane's hello (shared/pane/page-script.js).
export const PAGE_SOURCE = 'background-particles-page';

// The effects and mouse reactions, with their names in the pane.
export const EFFECTS = { links: 'Constellation', stars: 'Stars', snow: 'Snow', fireflies: 'Fireflies' };
export const MOUSE_MODES = { repulse: 'Push away', attract: 'Pull in', grab: 'Draw lines', bubble: 'Grow', none: 'Nothing' };
// 0 draws on every frame the browser offers, which is the display's refresh rate (Safari offers 60 unless
// its "Prefer Page Rendering Updates near 60fps" feature flag is off).
export const FRAME_RATES = { 0: 'Display rate', 60: '60 fps', 30: '30 fps' };

// The settings under backgroundParticles.*, with their defaults. color '' keeps the effect's own color.
export const DEFAULTS = { show: true, seeThrough: true, effect: 'links', mouse: 'repulse', amount: 1, speed: 1, opacity: 0.6, color: '', frameRate: 0 };
export const SETTING_KEYS = Object.keys(DEFAULTS);
// The sliders' ranges; amount and speed multiply the effect's own.
export const RANGES = { amount: [0.25, 3], speed: [0.25, 3], opacity: [0.05, 1] };

// value as a number within range, e.g. clamp(9, [0.25, 3], 1) → 3, or fallback when it isn't a number.
function clamp(value, range, fallback) {
  const [low, high] = range;
  return Number.isFinite(Number(value)) ? Math.min(high, Math.max(low, Number(value))) : fallback;
}

// The settings with anything invalid replaced by its default, e.g. { effect: 'rain' } → { effect: 'links', ... }.
export function normalizeConfig(raw = {}) {
  const pick = (key, allowed) => (Object.hasOwn(allowed, raw[key]) ? raw[key] : DEFAULTS[key]);
  return {
    show: typeof raw.show === 'boolean' ? raw.show : DEFAULTS.show,
    seeThrough: typeof raw.seeThrough === 'boolean' ? raw.seeThrough : DEFAULTS.seeThrough,
    effect: pick('effect', EFFECTS),
    mouse: pick('mouse', MOUSE_MODES),
    amount: clamp(raw.amount, RANGES.amount, DEFAULTS.amount),
    speed: clamp(raw.speed, RANGES.speed, DEFAULTS.speed),
    opacity: clamp(raw.opacity, RANGES.opacity, DEFAULTS.opacity),
    color: /^#[0-9a-f]{6}$/i.test(raw.color ?? '') ? raw.color.toLowerCase() : '',
    frameRate: Object.hasOwn(FRAME_RATES, String(raw.frameRate)) ? Number(raw.frameRate) : DEFAULTS.frameRate,
  };
}

// Each effect's particles before the amount and speed multipliers. count is per 1920×1080 of window.
const EFFECT_PARTICLES = {
  links: { count: 80, color: '#ffffff', size: { min: 1, max: 3 }, speed: 1, opacity: 0.8, links: true },
  stars: { count: 160, color: '#ffffff', size: { min: 0.5, max: 1.8 }, speed: 0.15, opacity: { min: 0.2, max: 1 }, twinkle: 0.6 },
  snow: { count: 120, color: '#ffffff', size: { min: 1, max: 4 }, speed: 1.2, opacity: { min: 0.4, max: 0.9 }, direction: 'bottom' },
  fireflies: { count: 50, color: '#ffd27a', size: { min: 1, max: 3 }, speed: 0.6, opacity: { min: 0.1, max: 1 }, twinkle: 1.5 },
};
// The color an effect uses while the color setting is empty, e.g. 'fireflies' → '#ffd27a'.
export const effectColor = (effect) => EFFECT_PARTICLES[effect]?.color ?? '#ffffff';

// What each mouse reaction does near the pointer. Grab's lines take the particles' color.
const modes = (color) => ({
  repulse: { distance: 110, duration: 0.4 },
  attract: { distance: 200, duration: 0.4, speed: 1 },
  grab: { distance: 180, links: { opacity: 0.5, color } },
  bubble: { distance: 160, size: 6, opacity: 1, duration: 2 },
});

// tsParticles' fpsLimit for a frame rate. tsParticles skips any frame that comes even slightly before
// 1/fpsLimit after the last one, and browser frame times jitter, so a cap equal to the display's rate drops
// frames at random, which stutters. A cap 10% above the rate keeps every frame at that rate, e.g. 33 on a
// 120 Hz display draws every fourth frame for a steady 30. The display rate needs no cap at all.
const NO_CAP_FPS = 1000;
const fpsLimit = (frameRate) => (frameRate ? Math.round(frameRate * 1.1) : NO_CAP_FPS);

// tsParticles options for config (normalized). show, seeThrough and opacity aren't in them: the page
// applies those to its layer, so changing one doesn't restart the particles.
export function particleOptions(config) {
  const effect = EFFECT_PARTICLES[config.effect];
  const color = config.color || effect.color;
  return {
    fullScreen: { enable: false },
    fpsLimit: fpsLimit(config.frameRate),
    // Focus moves into webviews (extension panes) often, which blurs the page, so the particles keep moving.
    pauseOnBlur: false,
    detectRetina: true,
    particles: {
      number: { value: Math.round(effect.count * config.amount), density: { enable: true, width: 1920, height: 1080 } },
      paint: { fill: { enable: true, color: { value: color } } },
      size: { value: effect.size },
      opacity: { value: effect.opacity, ...(effect.twinkle ? { animation: { enable: true, speed: effect.twinkle, sync: false } } : {}) },
      move: { enable: true, speed: effect.speed * config.speed, direction: effect.direction ?? 'none', random: !effect.direction, outModes: 'out' },
      ...(effect.links ? { links: { enable: true, color, distance: 140, opacity: 0.35, width: 1 } } : {}),
    },
    interactivity: {
      // The layer takes no clicks, so the page's own pointer moves are followed.
      detectsOn: 'window',
      events: { onHover: { enable: config.mouse !== 'none', mode: config.mouse }, onClick: { enable: false } },
      modes: modes(color),
    },
  };
}
