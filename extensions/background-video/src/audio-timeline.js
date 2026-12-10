// Lays decoded audio end to end, so each chunk starts exactly where the previous one ended.
// Container timestamps can't be trusted for this: in an MKV whose Opus frames are laced several to a
// block, a block with no stated duration gives all its frames the block's timestamp (Suzume has seven
// 20 ms frames at 1980.553 s, then a 140 ms jump). Scheduled by timestamp they overlap, then leave a gap.
// A jump larger than RESYNC_SECONDS is a real discontinuity in the file and is kept.
const RESYNC_SECONDS = 0.5;
// Consecutive samples are joined into chunks of at least CHUNK_SECONDS, because each chunk is one
// message to the page and one Web Audio source node there. TrueHD decodes 40-sample frames (0.83 ms),
// which would otherwise mean 1,200 a second; joined, it is 4.
const CHUNK_SECONDS = 0.25;

// Web Audio mixes down to the speakers by position only for mono, stereo, quad and 5.1. Any other
// count keeps its first channels and drops the rest, so 7.1 on stereo speakers would play left and
// right alone and lose the dialogue (centre). 7.1 (L, R, C, LFE, back pair, side pair) is folded to
// 5.1 here, each surround the sum of its back and side at -3 dB.
const SURROUND_FOLD_GAIN = Math.SQRT1_2;
export function webAudioChannels(channels) {
  if (channels.length !== 8) return channels;
  const [left, right, centre, lowFrequency, backLeft, backRight, sideLeft, sideRight] = channels;
  for (let index = 0; index < backLeft.length; index += 1) {
    backLeft[index] = (backLeft[index] + sideLeft[index]) * SURROUND_FOLD_GAIN;
    backRight[index] = (backRight[index] + sideRight[index]) * SURROUND_FOLD_GAIN;
  }
  return [left, right, centre, lowFrequency, backLeft, backRight];
}

// One planar Float32Array per channel from a mediabunny AudioSample, which is closed.
function planes(sample) {
  const channels = [];
  for (let planeIndex = 0; planeIndex < sample.numberOfChannels; planeIndex += 1) {
    const plane = new Float32Array(sample.numberOfFrames);
    sample.copyTo(plane, { planeIndex, format: 'f32-planar' });
    channels.push(plane);
  }
  sample.close();
  return channels;
}

function joined(pieces, timestamp, sampleRate) {
  const length = pieces.reduce((total, piece) => total + piece[0].length, 0);
  const channels = pieces[0].map(() => new Float32Array(length));
  let offset = 0;
  for (const piece of pieces) {
    piece.forEach((plane, channel) => channels[channel].set(plane, offset));
    offset += piece[0].length;
  }
  return { timestamp, sampleRate, channels: webAudioChannels(channels) };
}

// samples is an async iterable of AudioSamples; yields { timestamp, sampleRate, channels }.
export async function* contiguousAudio(samples) {
  let nextTimestamp = null;
  let pending = [];
  let pendingStart = 0;
  let format = null;
  const flush = () => {
    const chunk = joined(pending, pendingStart, format.sampleRate);
    pending = [];
    return chunk;
  };
  for await (const sample of samples) {
    if (!sample.numberOfFrames) {
      sample.close();
      continue;
    }
    const continues = nextTimestamp !== null && Math.abs(sample.timestamp - nextTimestamp) < RESYNC_SECONDS;
    const timestamp = continues ? nextTimestamp : sample.timestamp;
    const { sampleRate, numberOfChannels } = sample;
    if (pending.length && (!continues || numberOfChannels !== format.numberOfChannels || sampleRate !== format.sampleRate)) yield flush();
    if (!pending.length) {
      pendingStart = timestamp;
      format = { sampleRate, numberOfChannels };
    }
    const piece = planes(sample);
    pending.push(piece);
    nextTimestamp = timestamp + piece[0].length / sampleRate;
    if (nextTimestamp - pendingStart >= CHUNK_SECONDS) yield flush();
  }
  if (pending.length) yield flush();
}
