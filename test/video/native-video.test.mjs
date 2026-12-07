import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

// A SourceBuffer that, like the browser's, throws when appendBuffer or remove is called while
// a previous one is still updating. Each chunk is the timestamp of the packet it came from.
class FakeSourceBuffer extends EventTarget {
  constructor() {
    super();
    this.updating = false;
    this.times = [];
    this.log = [];
    this.overlaps = 0;
    this.quotaFailures = 0;
  }

  get buffered() {
    const times = this.times;
    return {
      length: times.length ? 1 : 0,
      start: () => Math.min(...times),
      end: () => Math.max(...times) + 1,
    };
  }

  begin(operation) {
    if (this.updating) {
      this.overlaps += 1;
      throw Object.assign(new Error('updating'), { name: 'InvalidStateError' });
    }
    this.updating = true;
    setTimeout(() => {
      operation();
      this.updating = false;
      this.dispatchEvent(new Event('updateend'));
    }, 1);
  }

  appendBuffer(chunk) {
    if (this.quotaFailures > 0) {
      this.quotaFailures -= 1;
      throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
    }
    this.begin(() => {
      this.times.push(chunk.time);
      this.log.push(['append', chunk.time]);
    });
  }

  remove(start, end) {
    this.begin(() => {
      this.times = this.times.filter((time) => time < start || time >= end);
      this.log.push(['remove', start, end]);
    });
  }
}

class FakeMediaSource extends EventTarget {
  constructor() {
    super();
    this.readyState = 'closed';
    FakeMediaSource.last = this;
  }

  open() {
    this.readyState = 'open';
    this.dispatchEvent(new Event('sourceopen'));
  }

  addSourceBuffer() {
    this.sourceBuffer = new FakeSourceBuffer();
    return this.sourceBuffer;
  }

  endOfStream() {
    this.ended = true;
  }
}
globalThis.MediaSource = FakeMediaSource;

class FakeElement extends EventTarget {
  constructor() {
    super();
    this.currentTime = 0;
    this.paused = true;
    this.readyState = 0;
    this.playbackRate = 1;
    this.srcObjectValue = null;
    this.loads = 0;
  }

  set srcObject(value) {
    this.srcObjectValue = value;
    if (value && FakeElement.openOnAttach) setTimeout(() => value.open(), 1);
  }

  get srcObject() { return this.srcObjectValue; }
  pause() { this.paused = true; }
  play() { this.paused = false; return Promise.resolve(); }
  load() { this.loads += 1; }
}
FakeElement.openOnAttach = true;

// One packet a second for the whole film, with a key frame every 5 s.
const LAST_PACKET = 200;
const packetAt = (timestamp) => (timestamp > LAST_PACKET ? null : { timestamp, type: timestamp % 5 === 0 ? 'key' : 'delta' });
const media = {
  EncodedPacketSink: class {
    async getKeyPacket(start) { return packetAt(Math.floor(start / 5) * 5); }
    async getFirstPacket() { return packetAt(0); }
    async getNextPacket(packet) { return packetAt(packet.timestamp + 1); }
  },
  EncodedVideoPacketSource: class {
    async add(packet) { await this.writer.write({ time: packet.timestamp }); }
  },
  Mp4OutputFormat: class {},
  AppendOnlyStreamTarget: class { constructor(writable) { this.writable = writable; } },
  Output: class {
    constructor({ target }) { this.writer = target.writable.getWriter(); }
    addVideoTrack(source) { source.writer = this.writer; }
    async start() {}
    async finalize() { await this.writer.close(); }
    async cancel() { this.canceled = true; }
  },
};

const { createNativeVideo } = await import('../../extensions/background-video/src/native-video.js');
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const videoTrack = { codec: 'avc', getDecoderConfig: async () => ({}) };
const created = [];

async function createVideo({ signal = new AbortController().signal, errors = [] } = {}) {
  const element = new FakeElement();
  const video = await createNativeVideo({
    media,
    element,
    videoTrack,
    mimeType: 'video/mp4',
    duration: LAST_PACKET + 1,
    clock: { playing: false, heardTime: () => element.currentTime },
    onError: (error) => errors.push(error),
    signal,
  });
  created.push(video);
  return { video, element, sourceBuffer: FakeMediaSource.last.sourceBuffer, errors };
}

afterEach(() => {
  for (const video of created.splice(0)) video.dispose();
  FakeElement.openOnAttach = true;
});

test('aborting while the MediaSource opens rejects promptly and detaches it', async () => {
  FakeElement.openOnAttach = false;
  const controller = new AbortController();
  const element = new FakeElement();
  const creating = createNativeVideo({
    media, element, videoTrack, mimeType: 'video/mp4', duration: 10,
    clock: { playing: false, heardTime: () => 0 }, onError: () => assert.fail('no error expected'), signal: controller.signal,
  });
  await sleep(5);
  controller.abort();
  await assert.rejects(creating, { name: 'AbortError' });
  assert.equal(element.srcObject, null);
  assert.equal(element.loads, 1);
});

test('an aborted signal disposes a created video', async () => {
  const controller = new AbortController();
  const { element } = await createVideo({ signal: controller.signal });
  controller.abort();
  assert.equal(element.srcObject, null);
});

test('seeks never overlap SourceBuffer updates, and a superseded feed appends nothing after the flush', async () => {
  const { video, element, sourceBuffer, errors } = await createVideo();
  video.start(0);
  await sleep(20);
  video.seek(100);
  video.seek(150);
  await sleep(120);
  assert.equal(sourceBuffer.overlaps, 0);
  assert.deepEqual(errors, []);
  const lastFlush = sourceBuffer.log.findLastIndex(([operation]) => operation === 'remove');
  assert.ok(lastFlush >= 0);
  const appendedAfter = sourceBuffer.log.slice(lastFlush + 1).map(([, time]) => time);
  assert.ok(appendedAfter.length > 0);
  assert.ok(appendedAfter.every((time) => time >= 150), `stale appends: ${appendedAfter}`);
  assert.equal(element.currentTime, 150);
});

test('a full buffer retries the append without overlapping the trim', async () => {
  const { video, sourceBuffer, errors } = await createVideo();
  sourceBuffer.quotaFailures = 2;
  video.start(0);
  // Each failed append waits 500 ms before it is tried again.
  await sleep(1150);
  assert.deepEqual(errors, []);
  assert.deepEqual(sourceBuffer.times.slice(0, 3), [0, 1, 2]);
  assert.equal(sourceBuffer.overlaps, 0);
});

test('a SourceBuffer error is reported once and releases the element', async () => {
  const { video, element, sourceBuffer, errors } = await createVideo();
  video.start(0);
  await sleep(10);
  sourceBuffer.dispatchEvent(new Event('error'));
  sourceBuffer.dispatchEvent(new Event('error'));
  await sleep(30);
  assert.equal(errors.length, 1);
  assert.equal(element.srcObject, null);
  const appended = sourceBuffer.log.length;
  await sleep(30);
  assert.equal(sourceBuffer.log.length, appended);
});

test('while paused the feed waits for the playhead instead of polling, and only playing runs the sync timer', async () => {
  const intervals = mock.method(globalThis, 'setInterval');
  try {
    const { video, element, sourceBuffer } = await createVideo();
    video.start(0);
    await sleep(100);
    // The feed stops AHEAD_SECONDS (20 s) past the playhead.
    assert.ok(sourceBuffer.times.includes(20) && !sourceBuffer.times.includes(22), `appended ${sourceBuffer.times}`);
    const appended = sourceBuffer.log.length;
    await sleep(300);
    assert.equal(sourceBuffer.log.length, appended);
    assert.equal(intervals.mock.callCount(), 0);
    // The playhead moving on wakes the feed.
    element.currentTime = 10;
    element.dispatchEvent(new Event('timeupdate'));
    await sleep(50);
    assert.ok(sourceBuffer.times.includes(30), `appended ${sourceBuffer.times}`);
    video.play();
    assert.equal(intervals.mock.callCount(), 1);
    video.pause();
    video.play();
    assert.equal(intervals.mock.callCount(), 2);
  } finally {
    intervals.mock.restore();
  }
});
