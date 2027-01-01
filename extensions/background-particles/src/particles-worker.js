// Background Particles' worker: it owns the canvas (an OffscreenCanvas from page.js) and draws on its own
// animation frames, so a busy editor doesn't hold up the particles and the particles cost the editor nothing.
// The page posts what only it can see: the settings, the window's size and the pointer. Nothing here pauses:
// the browser stops the worker's animation frames while the page is hidden and starts them again by itself
// when it shows, without waiting for the page's main thread, which is busy redrawing the editor right then.
import { createFramePacer, createParticles } from './simulation.js';

// A browser without requestAnimationFrame in workers gets a 60 fps timer instead.
const nextFrame = typeof requestAnimationFrame === 'function'
  ? (callback) => requestAnimationFrame(callback)
  : (callback) => setTimeout(() => callback(performance.now()), 1000 / 60);

const particles = createParticles();
const pacer = createFramePacer();
let canvas = null;
let context = null;
let pixelRatio = 1;
let frameRate = 0;
let frameRequested = false;

function resize(size) {
  pixelRatio = size.pixelRatio;
  canvas.width = Math.round(size.width * pixelRatio);
  canvas.height = Math.round(size.height * pixelRatio);
  particles.resize(size.width, size.height);
}

function frame(now) {
  frameRequested = false;
  requestFrame();
  const seconds = pacer.next(now, frameRate);
  if (seconds === null) return;
  particles.step(seconds);
  // Set on every frame, because a browser that restarts its graphics process gives the canvas back without
  // its scale. On a 2x display the particles would then fill only the top left quarter of the window.
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  particles.draw(context);
}
function requestFrame() {
  if (frameRequested) return;
  frameRequested = true;
  nextFrame(frame);
}

self.onmessage = ({ data }) => {
  if (data.type === 'start') {
    canvas = data.canvas;
    context = canvas.getContext('2d');
    resize(data.size);
  }
  if (data.config) {
    frameRate = data.config.frameRate;
    particles.configure(data.config);
  }
  if (data.type === 'size') resize(data.size);
  if (data.type === 'pointer') particles.point(data.x, data.y);
  if (canvas) requestFrame();
};
