// The page's half of playback (playback.js) against a scripted engine worker and AudioContext:
// when the clock starts after an open and after a seek.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

let now = 0;
let worker;
const realPerformance = Object.getOwnPropertyDescriptor(globalThis, 'performance');

class FakeWorker {
  constructor() {
    this.sent = [];
    worker = this;
  }

  postMessage(message) {
    this.sent.push(message);
  }

  terminate() {}

  // A message from the engine, e.g. emit({ type: 'videoReady', seek: 0 }).
  emit(data) {
    this.onmessage({ data });
  }

  last(type) {
    return this.sent.filter((message) => message.type === type).at(-1);
  }
}

class FakeAudioBuffer {
  constructor({ sampleRate, length }) {
    this.duration = length / sampleRate;
  }

  copyToChannel() {}
}

beforeEach(() => {
  now = 0;
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now, timeOrigin: 0 } });
  Object.assign(globalThis, {
    Worker: FakeWorker,
    AudioBuffer: FakeAudioBuffer,
    window: { devicePixelRatio: 2 },
    document: { createElement: () => ({ style: {}, transferControlToOffscreen: () => ({}) }) },
  });
});
afterEach(() => Object.defineProperty(globalThis, 'performance', realPerformance));

const { createPlayer } = await import('../../extensions/background-video/src/playback.js');

// Opens a film with one audio track. The returned player is disposed by the test's signal.
async function openFilm(context) {
  const controller = new AbortController();
  context.after(() => controller.abort());
  const audioContext = { currentTime: 0, createBufferSource: () => ({ connect() {}, start() {}, stop() {} }) };
  const creating = createPlayer({
    url: 'https://media.example.net/film.mkv',
    authorization: '',
    audio: { context: audioContext, output: {} },
    area: { rect: { width: 1512, height: 900 }, fit: 'cover' },
    signal: controller.signal,
    onError: (error) => assert.fail(error),
    onChange() {},
    onNotice() {},
  });
  worker.emit({ type: 'opened', duration: 7200, videoSize: { width: 1920, height: 1080 }, audioTrackLabels: ['1. aac 2ch'] });
  return creating;
}

// One second of decoded sound at timestamp, for the audio the page last asked for.
const sendAudio = (timestamp) => worker.emit({ type: 'audio', generation: worker.last('startAudio').generation, timestamp, sampleRate: 48000, channels: [new Float32Array(48000)] });

test('after an open, the clock waits for the picture as well as the sound', async (context) => {
  const player = await openFilm(context);
  player.play();
  sendAudio(0);
  assert.equal(player.buffering, true, 'sound alone does not start the clock');
  worker.emit({ type: 'videoReady', seek: 0 });
  assert.equal(player.buffering, false);
  assert.equal(worker.last('clock').running, true);
});

test('after a seek, an answer for an earlier position does not start the clock', async (context) => {
  const player = await openFilm(context);
  worker.emit({ type: 'videoReady', seek: 0 });
  player.seekTo(600);
  player.play();
  sendAudio(600);
  assert.equal(player.buffering, true);
  worker.emit({ type: 'videoReady', seek: worker.last('seek').id });
  assert.equal(player.buffering, false);
  assert.equal(player.time(), 600);
});

test('a picture that takes over 3 seconds no longer holds the sound back', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const player = await openFilm(context);
  player.seekTo(600);
  player.play();
  sendAudio(600);
  now = 2900;
  context.mock.timers.tick(250);
  assert.equal(player.buffering, true);
  now = 3100;
  context.mock.timers.tick(250);
  assert.equal(player.buffering, false);
});

test('audio delay holds the picture back without moving the sound', async (context) => {
  const player = await openFilm(context);
  worker.emit({ type: 'videoReady', seek: 0 });
  player.play();
  sendAudio(0);
  player.setAudioDelay(0.2);
  const clock = worker.last('clock');
  assert.equal(clock.running, true);
  assert.ok(Math.abs(clock.mediaTime - (player.time() - 0.2)) < 1e-9);
});
