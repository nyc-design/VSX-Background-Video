import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contiguousAudio } from '../../extensions/background-video/src/audio-timeline.js';

// A stand-in for mediabunny's AudioSample: mono, every value set to fill.
function sample(timestamp, numberOfFrames, fill = 1, sampleRate = 1000) {
  return {
    timestamp, numberOfFrames, sampleRate, numberOfChannels: 1, closed: false,
    copyTo(plane) { plane.fill(fill); },
    close() { this.closed = true; },
  };
}
async function collect(samples) {
  const chunks = [];
  for await (const chunk of contiguousAudio((async function* () { yield* samples; })())) chunks.push(chunk);
  return chunks;
}

test('contiguousAudio lays laced frames that share a timestamp end to end', async () => {
  // Seven 20 ms Opus frames stamped with their block's timestamp, as in an MKV block without a duration.
  const samples = Array.from({ length: 7 }, () => sample(10, 20));
  const chunks = await collect(samples);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].timestamp, 10);
  assert.equal(chunks[0].channels[0].length, 140);
  assert.ok(samples.every((each) => each.closed));
});

test('contiguousAudio joins short samples into chunks of at least 0.25 s', async () => {
  const chunks = await collect(Array.from({ length: 10 }, (_, index) => sample(index * 0.1, 100)));
  assert.deepEqual(chunks.map((chunk) => [+chunk.timestamp.toFixed(6), chunk.channels[0].length]), [[0, 300], [0.3, 300], [0.6, 300], [0.9, 100]]);
});

test('contiguousAudio keeps a real jump in the file and a change of sample rate', async () => {
  const chunks = await collect([sample(0, 100), sample(5, 100), sample(5.1, 100, 1, 2000)]);
  assert.deepEqual(chunks.map((chunk) => [chunk.timestamp, chunk.sampleRate]), [[0, 1000], [5, 1000], [5.1, 2000]]);
});

test('contiguousAudio skips and closes empty samples', async () => {
  const empty = sample(0, 0);
  const chunks = await collect([empty, sample(0, 300)]);
  assert.equal(chunks.length, 1);
  assert.ok(empty.closed);
});
