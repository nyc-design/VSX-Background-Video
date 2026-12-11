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
let frameRate = 0;
let frameRequested = false;

function resize({ width, height, pixelRatio }) {
  canvas.width = Math.round(width * pixelRatio);
  canvas.height = Math.round(height * pixelRatio);
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  particles.resize(width, height);
}

function frame(now) {
  frameRequested = false;
  requestFrame();
  const seconds = pacer.next(now, frameRate);
  if (seconds === null) return;
  particles.step(seconds);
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
