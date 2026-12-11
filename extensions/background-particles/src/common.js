// Shared by the extension host, the side pane (pane.js) and the workbench page (page.js).

// The pane tags what it sends the page, so the page can tell it apart from other messages.
export const PANE_SOURCE = 'background-particles-pane';
// The page tags its answer to the pane's hello (shared/pane/page-script.js).
export const PAGE_SOURCE = 'background-particles-page';
// The Trusted Types policy that starts the particles' worker in VS Code desktop (shared/page/start-worker.js).
export const WORKER_POLICY = 'backgroundParticles';

// The effects and mouse reactions, with their names in the pane.
export const EFFECTS = { links: 'Constellation', stars: 'Stars', snow: 'Snow', fireflies: 'Fireflies' };
export const MOUSE_MODES = { repulse: 'Push away', attract: 'Pull in', grab: 'Draw lines', bubble: 'Grow', none: 'Nothing' };
// 0 draws on every frame the browser offers, which is the display's refresh rate (Safari offers 60 unless
// its "Prefer Page Rendering Updates near 60fps" feature flag is off).
export const FRAME_RATES = { 0: 'Display rate', 60: '60 fps', 30: '30 fps' };

// The settings under backgroundParticles.*, with their defaults. color '' keeps the effect's own color.
export const DEFAULTS = { show: true, seeThrough: true, effect: 'links', mouse: 'repulse', amount: 1, speed: 1, opacity: 0.6, color: '', frameRate: 0 };
export const SETTING_KEYS = Object.keys(DEFAULTS);
// The settings a workspace can have its own of. Show and See-through UI stay the same in every window,
// as Background Images' do.
export const LOOK_KEYS = SETTING_KEYS.filter((key) => key !== 'show' && key !== 'seeThrough');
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

// Each effect's particles before the amount and speed multipliers. count is per 1920×1080 of window,
// size is a radius range in CSS pixels, speed is pixels per 60th of a second, and twinkle sweeps the
// opacity range back and forth (see simulation.js).
export const EFFECT_PARTICLES = {
  links: { count: 80, color: '#ffffff', size: [1, 3], speed: 1, opacity: [0.8, 0.8], links: true },
  stars: { count: 160, color: '#ffffff', size: [0.5, 1.8], speed: 0.15, opacity: [0.2, 1], twinkle: 0.6 },
  snow: { count: 120, color: '#ffffff', size: [1, 4], speed: 1.2, opacity: [0.4, 0.9], falls: true },
  fireflies: { count: 50, color: '#ffd27a', size: [1, 3], speed: 0.6, opacity: [0.1, 1], twinkle: 1.5 },
};
// The color an effect uses while the color setting is empty, e.g. 'fireflies' → '#ffd27a'.
export const effectColor = (effect) => EFFECT_PARTICLES[effect]?.color ?? '#ffffff';

