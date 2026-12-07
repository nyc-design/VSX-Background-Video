// Plays the video track through a muted <video> element, which Safari decodes in hardware and
// presents on the compositor at the display's own cadence. mediabunny remuxes the MKV's video
// packets into fragmented MP4 (no re-encoding) and Media Source Extensions takes the fragments.
// The page's CSP (`media-src 'self'`) refuses blob: URLs, so the MediaSource is attached with
// srcObject. Audio stays on the Web Audio path (Safari's MSE has no Opus or FLAC in MP4), and
// the video follows the audio clock by nudging playbackRate. Nothing polls while paused.
import { createWakeup, sleep } from './common.js';

const AHEAD_SECONDS = 20;
// Drift between picture and sound: under SMOOTH_DRIFT nothing changes, up to SEEK_DRIFT the
// playback rate leans up to 10%, and past that the video jumps to the sound. A jump restarts the
// decoder at a key frame (seconds apart in a 4K film), which shows as a freeze, so it is the last resort.
const SMOOTH_DRIFT = 0.03;
const SEEK_DRIFT = 1.5;
const SYNC_MS = 200;

// Plain MediaSource keeps what was appended; ManagedMediaSource (only on iPhone/iPad) may evict
// buffered video ahead of the playhead whenever the browser decides to.
const MediaSourceClass = globalThis.MediaSource ?? globalThis.ManagedMediaSource;

// Safari takes a MediaSource as srcObject; Chromium only takes one made in a worker, and
// throws. Those browsers draw to the canvas instead.
let srcObjectWorks = null;
function canAttach() {
  if (srcObjectWorks === null) {
    try {
      document.createElement('video').srcObject = new MediaSourceClass();
      srcObjectWorks = true;
    } catch {
      srcObjectWorks = false;
    }
  }
  return srcObjectWorks;
}

// The MIME type for the remuxed track, or null when this browser's MSE can't take it.
// mediabunny writes HEVC with an hvc1 sample entry, whichever form the MKV declared.
export async function nativeMimeType(videoTrack) {
  if (!MediaSourceClass || !canAttach()) return null;
  let codec;
  try {
    codec = (await videoTrack.getCodecParameterString())?.replace(/^hev1\./, 'hvc1.');
  } catch {
    return null;
  }
  const type = codec && `video/mp4; codecs="${codec}"`;
  return type && MediaSourceClass.isTypeSupported(type) ? type : null;
}

// clock.heardTime() is the media time of the sound being heard, clock.playing whether it runs.
export async function createNativeVideo({ media, element, videoTrack, mimeType, duration, clock, onError, signal }) {
  const { AppendOnlyStreamTarget, EncodedPacketSink, EncodedVideoPacketSource, Mp4OutputFormat, Output } = media;
  const mediaSource = new MediaSourceClass();
  element.muted = true;
  element.playsInline = true;
  // ManagedMediaSource needs either an AirPlay alternative or remote playback turned off.
  element.disableRemotePlayback = true;
  const lifetime = new AbortController();
  // Wakes the feed when the playhead moves (timeupdate), the browser wants data, or a seek replaces it.
  const progress = createWakeup();
  let syncTimer = null;
  let activeOutput;
  let restarting = false;
  function cancelOutput() {
    const output = activeOutput;
    activeOutput = null;
    output?.cancel().catch(() => {});
  }
  function dispose() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    cancelOutput();
    clearInterval(syncTimer);
    progress.notify();
    signal.removeEventListener('abort', dispose);
    if (element.srcObject !== mediaSource) return;
    element.pause();
    element.srcObject = null;
    element.load();
  }
  function fail(error) {
    if (lifetime.signal.aborted) return;
    dispose();
    onError(error);
  }
  function waitFor(target, type) {
    return new Promise((resolve, reject) => {
      const aborted = () => reject(lifetime.signal.reason);
      lifetime.signal.addEventListener('abort', aborted, { once: true });
      target.addEventListener(type, () => {
        lifetime.signal.removeEventListener('abort', aborted);
        resolve();
      }, { once: true, signal: lifetime.signal });
    });
  }
  signal.throwIfAborted();
  signal.addEventListener('abort', dispose, { once: true });
  const options = { signal: lifetime.signal };
  let sourceBuffer, packetSink, decoderConfig;
  try {
    element.addEventListener('error', () => fail(new Error(element.error?.message || 'Video element failed')), options);
    mediaSource.addEventListener('sourceclose', () => fail(new Error('Video source closed')), options);
    element.srcObject = mediaSource;
    if (mediaSource.readyState !== 'open') await waitFor(mediaSource, 'sourceopen');
    lifetime.signal.throwIfAborted();
    mediaSource.duration = duration;
    sourceBuffer = mediaSource.addSourceBuffer(mimeType);
    sourceBuffer.addEventListener('error', () => fail(new Error('Video buffer failed')), options);
    packetSink = new EncodedPacketSink(videoTrack);
    decoderConfig = await videoTrack.getDecoderConfig();
    lifetime.signal.throwIfAborted();
  } catch (error) {
    dispose();
    throw error;
  }

  const state = { generation: 0, appendedEnd: 0, drift: 0, seeks: 0, droppedBase: 0 };
  // Timestamps of the key frames the current feed has appended, oldest first.
  let keyTimes = [];
  // ManagedMediaSource says when the browser wants data; MediaSource always does.
  let streaming = mediaSource.streaming ?? true;
  mediaSource.addEventListener('startstreaming', () => { streaming = true; progress.notify(); }, options);
  mediaSource.addEventListener('endstreaming', () => { streaming = false; }, options);
  element.addEventListener('timeupdate', progress.notify, options);

  const updated = () => (sourceBuffer.updating
    ? waitFor(sourceBuffer, 'updateend')
    : Promise.resolve());
  const current = (generation) => !lifetime.signal.aborted && generation === state.generation;
  // An append or removal owns the buffer through updateend. A newer seek skips queued older work.
  let mutations = Promise.resolve();
  function mutate(generation, operation) {
    const next = mutations.then(async () => {
      if (!current(generation)) return;
      operation();
      await updated();
    });
    mutations = next.catch(() => {});
    return next;
  }
  const bufferedEnd = () => {
    const ranges = sourceBuffer.buffered;
    for (let index = 0; index < ranges.length; index += 1) {
      if (ranges.start(index) <= element.currentTime + 0.5 && ranges.end(index) >= element.currentTime) return ranges.end(index);
    }
    return element.currentTime;
  };

  // Appends one chunk, first freeing what was played long ago when the browser is out of room.
  async function append(generation, data) {
    for (let attempt = 0; current(generation); attempt += 1) {
      try {
        await mutate(generation, () => sourceBuffer.appendBuffer(data));
        return;
      } catch (error) {
        if (error.name !== 'QuotaExceededError' || attempt > 20) throw error;
        await mutate(generation, trimBehind);
        await sleep(500);
      }
    }
  }

  // Removing a frame also removes every frame decoded after it up to the next key frame, so a cut
  // inside a group of pictures can take the playhead's group with it (Suzume's run up to 10 s).
  // The cut is at key frame A whose next key frame B is already played: anything dragged along ends at B.
  function trimBehind() {
    const playedKey = keyTimes.findLastIndex((time) => time <= element.currentTime);
    if (playedKey < 1) return;
    const cut = keyTimes[playedKey - 1];
    keyTimes = keyTimes.slice(playedKey - 1);
    if (sourceBuffer.buffered.length && sourceBuffer.buffered.start(0) < cut) {
      sourceBuffer.remove(0, cut);
    }
  }

  // Remuxes from the key frame at or before `start` until the file ends or a seek replaces this run.
  async function feed(generation, start) {
    let output = null;
    try {
      let packet = await packetSink.getKeyPacket(start);
      if (!current(generation)) return;
      packet ??= await packetSink.getFirstPacket();
      if (!current(generation)) return;
      // The init segment and each fragment arrive here in order, and go to the SourceBuffer as they come.
      const writable = new WritableStream({ write: (chunk) => append(generation, chunk) });
      output = new Output({ format: new Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 1 }), target: new AppendOnlyStreamTarget(writable) });
      activeOutput = output;
      const source = new EncodedVideoPacketSource(videoTrack.codec);
      output.addVideoTrack(source);
      await output.start();
      let first = true;
      while (packet && current(generation)) {
        while (current(generation) && (!streaming || packet.timestamp - element.currentTime > AHEAD_SECONDS)) {
          await mutate(generation, trimBehind);
          await progress.wait();
        }
        if (!current(generation)) return;
        if (packet.type === 'key') keyTimes.push(packet.timestamp);
        await source.add(packet, first ? { decoderConfig } : undefined);
        if (!current(generation)) return;
        first = false;
        state.appendedEnd = packet.timestamp;
        packet = await packetSink.getNextPacket(packet);
      }
      if (!current(generation)) return;
      await output.finalize();
      if (current(generation)) activeOutput = null;
      await mutate(generation, () => { if (mediaSource.readyState === 'open') mediaSource.endOfStream(); });
    } catch (error) {
      if (current(generation)) fail(error);
    }
  }

  // Starts feeding from `time`, dropping what was buffered for another position.
  async function restart(time) {
    const generation = ++state.generation;
    restarting = true;
    cancelOutput();
    progress.notify();
    try {
      await mutate(generation, () => {
        if (sourceBuffer.buffered.length) sourceBuffer.remove(0, Infinity);
      });
      if (!current(generation)) return;
      element.currentTime = time;
      state.appendedEnd = time;
      keyTimes = [];
      restarting = false;
      await feed(generation, time);
    } catch (error) {
      if (current(generation)) fail(error);
    }
  }

  const isBuffered = (time) => {
    const ranges = sourceBuffer.buffered;
    for (let index = 0; index < ranges.length; index += 1) {
      if (ranges.start(index) <= time && ranges.end(index) > time + 0.5) return true;
    }
    return false;
  };

  // The feed is appending toward `time`: it lies between the buffered start and a few seconds past the last packet sent.
  const isComing = (time) => {
    const ranges = sourceBuffer.buffered;
    return ranges.length > 0 && time >= ranges.start(0) && time <= state.appendedEnd + 3;
  };

  // Keeps the picture on the sound while the clock runs: lean the rate for small drift, jump for large drift.
  function followClock() {
    if (restarting || lifetime.signal.aborted || !clock.playing) return;
    if (element.paused && !element.ended) element.play().catch(() => {});
    if (element.readyState < 2 || element.seeking) return;
    const target = clock.heardTime();
    const drift = element.currentTime - target;
    state.drift = drift;
    if (Math.abs(drift) > SEEK_DRIFT) {
      element.playbackRate = 1;
      if (isBuffered(target)) {
        state.seeks += 1;
        element.currentTime = target;
      } else if (!isComing(target)) {
        // Only a position the feed won't reach soon is flushed and fed again; emptying the
        // buffer for data already on its way would turn a short wait into a long black gap.
        state.seeks += 1;
        restart(target);
      }
    } else if (Math.abs(drift) > SMOOTH_DRIFT) {
      element.playbackRate = Math.min(1.1, Math.max(0.9, 1 - drift / 4));
    } else if (element.playbackRate !== 1) {
      element.playbackRate = 1;
    }
  }

  return {
    play() {
      // A seek makes the decoder start again from a key frame, so resume in place when close enough.
      if (Math.abs(element.currentTime - clock.heardTime()) > SEEK_DRIFT) element.currentTime = clock.heardTime();
      element.play().catch(() => {});
      syncTimer ??= setInterval(followClock, SYNC_MS);
    },
    pause() {
      clearInterval(syncTimer);
      syncTimer = null;
      element.pause();
    },
    seek(time) {
      if (!restarting && isBuffered(time)) element.currentTime = time;
      else restart(time);
    },
    start(time) {
      restart(time);
    },
    // The stats overlay's text since the last call.
    takeStatsLine() {
      const quality = element.getVideoPlaybackQuality?.();
      const dropped = quality ? quality.droppedVideoFrames - state.droppedBase : 0;
      if (quality) state.droppedBase = quality.droppedVideoFrames;
      const line = `native video · buffered ahead ${Math.max(0, bufferedEnd() - element.currentTime).toFixed(1)} s`
        + `\ndropped ${dropped} · sound sync ${Math.round(state.drift * 1000)} ms · rate ${element.playbackRate.toFixed(2)} · jumps ${state.seeks}`;
      state.seeks = 0;
      return line;
    },
    dispose,
  };
}
