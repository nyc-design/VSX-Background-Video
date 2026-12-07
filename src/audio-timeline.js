// Lays decoded audio buffers end to end, so each starts exactly where the previous one ended.
// Container timestamps can't be trusted for this: in an MKV whose Opus frames are laced several to a
// block, a block with no stated duration gives all its frames the block's timestamp (Suzume has seven
// 20 ms frames at 1980.553 s, then a 140 ms jump). Scheduled by timestamp they overlap, then leave a gap.
// A jump larger than RESYNC_SECONDS is a real discontinuity in the file and is kept.
const RESYNC_SECONDS = 0.5;
// Consecutive buffers are joined into chunks of at least CHUNK_SECONDS, because each chunk becomes one
// Web Audio source node created on the main thread. TrueHD decodes 40-sample frames (0.83 ms), which
// would otherwise mean 1,200 nodes a second; joined, it is about 10.
const CHUNK_SECONDS = 0.1;

function joined(buffers) {
  if (buffers.length === 1) return buffers[0];
  const { numberOfChannels, sampleRate } = buffers[0];
  const result = new AudioBuffer({ numberOfChannels, sampleRate, length: buffers.reduce((total, buffer) => total + buffer.length, 0) });
  let offset = 0;
  for (const buffer of buffers) {
    for (let channel = 0; channel < numberOfChannels; channel += 1) result.copyToChannel(buffer.getChannelData(channel), channel, offset);
    offset += buffer.length;
  }
  return result;
}

export async function* contiguousBuffers(buffers) {
  let nextTimestamp = null;
  let pending = [];
  let pendingStart = 0;
  for await (const entry of buffers) {
    const continues = nextTimestamp !== null && Math.abs(entry.timestamp - nextTimestamp) < RESYNC_SECONDS;
    const timestamp = continues ? nextTimestamp : entry.timestamp;
    const first = pending[0];
    if (first && (!continues || entry.buffer.numberOfChannels !== first.numberOfChannels || entry.buffer.sampleRate !== first.sampleRate)) {
      yield { buffer: joined(pending), timestamp: pendingStart };
      pending = [];
    }
    if (pending.length === 0) pendingStart = timestamp;
    pending.push(entry.buffer);
    nextTimestamp = timestamp + entry.buffer.duration;
    if (nextTimestamp - pendingStart >= CHUNK_SECONDS) {
      yield { buffer: joined(pending), timestamp: pendingStart };
      pending = [];
    }
  }
  if (pending.length > 0) yield { buffer: joined(pending), timestamp: pendingStart };
}
