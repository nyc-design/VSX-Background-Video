// Lays decoded audio buffers end to end, so each starts exactly where the previous one ended.
// Container timestamps can't be trusted for this: in an MKV whose Opus frames are laced several to a
// block, a block with no stated duration gives all its frames the block's timestamp (Suzume has seven
// 20 ms frames at 1980.553 s, then a 140 ms jump). Scheduled by timestamp they overlap, then leave a gap.
// A jump larger than RESYNC_SECONDS is a real discontinuity in the file and is kept.
const RESYNC_SECONDS = 0.5;

export async function* contiguousBuffers(buffers) {
  let nextTimestamp = null;
  for await (const entry of buffers) {
    const timestamp = nextTimestamp !== null && Math.abs(entry.timestamp - nextTimestamp) < RESYNC_SECONDS ? nextTimestamp : entry.timestamp;
    nextTimestamp = timestamp + entry.buffer.duration;
    yield { buffer: entry.buffer, timestamp };
  }
}
