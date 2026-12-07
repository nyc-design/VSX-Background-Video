// Run with: node --test --experimental-test-module-mocks test/
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

const registered = [];
const workers = [];

class FakeWorker {
  constructor() {
    this.freed = 0;
    this.pending = [];
    this.ready = FakeWorker.nextReady ?? Promise.resolve();
    FakeWorker.nextReady = null;
    workers.push(this);
  }

  decodeFrames() {
    return new Promise((resolve, reject) => this.pending.push({ resolve, reject }));
  }

  async free() {
    this.freed += 1;
    await Promise.resolve();
    for (const { reject } of this.pending) reject(new Error('worker freed'));
  }
}

mock.module('mediabunny', {
  namedExports: {
    AudioSample: class { constructor(init) { Object.assign(this, init); } },
    CustomAudioDecoder: class {},
    registerDecoder: (decoderClass) => registered.push(decoderClass),
  },
});
mock.module('@wasm-audio-decoders/flac', { namedExports: { FLACDecoderWebWorker: FakeWorker } });
mock.module('opus-decoder', { namedExports: { OpusDecoderWebWorker: FakeWorker } });

const { registerFlacDecoder } = await import('../src/wasm-audio-decoders.js');
registerFlacDecoder();
const FlacDecoder = registered.at(-1);

async function createDecoder() {
  const decoder = new FlacDecoder();
  decoder.samples = [];
  decoder.onSample = (sample) => decoder.samples.push(sample);
  await decoder.init();
  return { decoder, worker: workers.at(-1) };
}

test('close resolves only after the worker is freed, and frees it once', async () => {
  const { decoder, worker } = await createDecoder();
  let freedBeforeResolve = false;
  const closing = decoder.close().then(() => { freedBeforeResolve = worker.freed === 1; });
  decoder.close();
  await closing;
  assert.equal(freedBeforeResolve, true);
  assert.equal(worker.freed, 1);
});

test('a decode rejected because close freed its worker reports no error and no sample', async () => {
  const { decoder } = await createDecoder();
  const decoding = decoder.decode({ data: new Uint8Array(1), timestamp: 0 });
  await decoder.close();
  await assert.doesNotReject(decoding);
  assert.equal(decoder.samples.length, 0);
});

test('a decode that finishes after close delivers no sample', async () => {
  const { decoder, worker } = await createDecoder();
  const decoding = decoder.decode({ data: new Uint8Array(1), timestamp: 0 });
  const { resolve } = worker.pending.shift();
  decoder.close();
  resolve({ channelData: [new Float32Array(4)], samplesDecoded: 4, sampleRate: 48000 });
  await decoding;
  assert.equal(decoder.samples.length, 0);
});

test('a decode error on the live worker still reaches mediabunny', async () => {
  const { decoder, worker } = await createDecoder();
  const decoding = decoder.decode({ data: new Uint8Array(1), timestamp: 0 });
  worker.pending.shift().reject(new Error('corrupt frame'));
  await assert.rejects(decoding, /corrupt frame/);
  await decoder.close();
});

test('a worker that fails to start is freed before init rejects', async () => {
  FakeWorker.nextReady = Promise.reject(new Error('no wasm'));
  const decoder = new FlacDecoder();
  await assert.rejects(decoder.init(), /no wasm/);
  assert.equal(workers.at(-1).freed, 1);
});
