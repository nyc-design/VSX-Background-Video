// The video engine, in one dedicated Worker: reading the file, demuxing, decoding and drawing the
// picture never touch the page's main thread, so a busy editor can't hold up a frame.
// It is one worker on purpose. Safari routes messages between two workers through the main thread
// (measured: 9,300 messages a second drop to none while the page is busy), so a pipeline split
// across workers stalls whenever the editor does. Inside one worker, nothing waits on the page.
// That holds for sibling workers. The audio decoders that start a worker of their own from this one
// (FLAC, multichannel Opus, AC-3, DTS, TrueHD) are not held up: in Safari 27.2, FLAC and 5.1 Opus kept
// decoding through a 6 s block of the page, as AAC on WebCodecs did.
//
// mediabunny does the media work (range reads, demuxing, WebCodecs and WebAssembly decoders).
// This file only schedules it:
// - read-ahead walks the video packets up to READ_AHEAD_SECONDS ahead, keeping UrlSource's download
//   running into its cache;
// - the frame producer keeps a few decoded frames queued;
// - render (the worker's own animation frames) draws the frame due now on the OffscreenCanvas;
// - audio is decoded AUDIO_AHEAD_SECONDS ahead and posted to the page, which plays it through Web
//   Audio. Scheduled audio keeps playing while the page is busy, so the page's audio clock leads,
//   and this worker follows the time mapping the page posts (see the clock message).
import { ALL_FORMATS, AudioSampleSink, EncodedPacketSink, Input, UrlSource, VideoSampleSink } from 'mediabunny';
import { createWakeup, sleep } from './common.js';
import { contiguousAudio } from './audio-timeline.js';
import { createReadRecovery } from './read-recovery.js';

// UrlSource's cache must hold the read-ahead plus what's being decoded.
const CACHE_BYTES = 192 * 2 ** 20;
const READ_AHEAD_SECONDS = 30;
const READ_AHEAD_BYTES = 128 * 2 ** 20;
// Decoded audio runs this far ahead of the clock, which is how long the page can be busy without a gap.
const AUDIO_AHEAD_SECONDS = 4;
// A failed video read or decode is tried again this many times before the film closes with the error.
const VIDEO_RETRIES = 3;
// 4K frames hold scarce hardware decoder surfaces, so fewer are queued.
const queueSizeFor = (track) => (track.displayWidth * track.displayHeight > 2.5e6 ? 4 : 8);
const nextFrame = typeof requestAnimationFrame === 'function'
  ? (callback) => requestAnimationFrame(callback)
  : (callback) => setTimeout(() => callback(performance.now()), 16);

// Safari's WebCodecs has no decoder for these, so WebAssembly decoders load only when a file needs one.
const extensionDecoders = {
  ac3: () => import('@mediabunny/ac3').then((module) => module.registerAc3Decoder()),
  eac3: () => import('@mediabunny/ac3').then((module) => module.registerAc3Decoder()),
  dts: () => import('@mediabunny/dts').then((module) => module.registerDtsDecoder()),
  truehd: () => import('@mediabunny/truehd').then((module) => module.registerTrueHdDecoder()),
  flac: () => import('./wasm-audio-decoders.js').then((module) => module.registerFlacDecoder()),
  opus: () => import('./wasm-audio-decoders.js').then((module) => module.registerOpusDecoder()),
};
const registeredDecoders = new Set();
async function ensureDecoder(track) {
  const loader = extensionDecoders[track.codec];
  if (!loader || registeredDecoders.has(track.codec)) return;
  await loader();
  registeredDecoders.add(track.codec);
}

const post = (message, transfer = []) => self.postMessage(message, transfer);
const fail = (error) => {
  if (engine?.disposed) return;
  console.error('background-video engine:', error);
  post({ type: 'error', message: String(error?.message ?? error) });
};

let engine = null;

// The clock mapping from the page: mediaTime is heard at epoch (performance.timeOrigin + now, in ms).
// While the page is busy no new mapping arrives, and the time runs on from the last one.
const clock = { running: false, mediaTime: 0, epoch: 0 };
const epochNow = () => performance.timeOrigin + performance.now();
const mediaNow = () => (clock.running ? clock.mediaTime + (epochNow() - clock.epoch) / 1000 : clock.mediaTime);

async function open({ url, authorization, canvas, area }) {
  const requestInit = authorization ? { headers: { Authorization: authorization } } : {};
  const recovery = createReadRecovery({ pageOrigin: self.location.origin });
  const input = new Input({ formats: ALL_FORMATS, source: new UrlSource(url, { requestInit, maxCacheSize: CACHE_BYTES, parallelism: 2, ...recovery }) });
  const videoTrack = await input.getPrimaryVideoTrack();
  if (!videoTrack) throw new Error('the file has no video track');
  if (!(await videoTrack.canDecode())) {
    const codec = videoTrack.codec ?? videoTrack.internalCodecId;
    throw new Error(/mpeg2|mpeg-2/i.test(String(codec))
      ? 'this is MPEG-2 video (DVD-era), which no browser can decode. Remux or re-encode it to H.264 or HEVC'
      : `this browser can't decode ${codec} video`);
  }
  const audioTracks = [];
  for (const track of await input.getAudioTracks()) {
    await ensureDecoder(track);
    if (await track.canDecode()) audioTracks.push(track);
  }
  const duration = await input.computeDuration();
  engine = createEngine({ input, videoTrack, audioTracks, duration, canvas, area });
  post({
    type: 'opened',
    duration,
    videoCodec: videoTrack.codec,
    videoSize: { width: videoTrack.displayWidth, height: videoTrack.displayHeight },
    audioTrackLabels: audioTracks.map((track, index) => `${index + 1}. ${track.codec} ${track.numberOfChannels}ch ${track.languageCode ?? ''}`.trim()),
  });
}

function createEngine({ input, videoTrack, audioTracks, duration, canvas, area }) {
  const videoSink = new VideoSampleSink(videoTrack);
  const packetSink = new EncodedPacketSink(videoTrack);
  const queueSize = queueSizeFor(videoTrack);
  const context = canvas.getContext('2d', { alpha: false });
  const changes = createWakeup();
  const frameRoom = createWakeup();
  // readySeek is the seek the page still waits to hear a picture for (see announceReady); 0 is the open itself.
  const state = { disposed: false, playing: false, generation: 0, start: 0, frames: [], producerDone: false, rendering: false, redraw: false, showFirstFrame: false, readySeek: 0, videoFailures: 0 };
  let readAhead = { seconds: 0, bytes: 0 };
  const stats = { dropped: 0, starved: 0, longestStarve: 0, maxFrameGap: 0, drawTime: 0, longestDraw: 0, draws: 0 };
  let starvedSince = 0;
  let lastRender = 0;
  let audio = { generation: -1, iterator: null };

  // The canvas is only as large as its area on screen in device pixels (never larger than the video),
  // keeping the aspect ratio: a 4K frame in a 3024-pixel-wide window needs 40% fewer pixels.
  function sizeCanvas({ width, height, devicePixelRatio, fit }) {
    const coverScale = Math.max(width / videoTrack.displayWidth, height / videoTrack.displayHeight);
    const containScale = Math.min(width / videoTrack.displayWidth, height / videoTrack.displayHeight);
    const scale = Math.min(1, (fit === 'cover' ? coverScale : containScale) * devicePixelRatio) || 1;
    const newWidth = Math.round(videoTrack.displayWidth * scale);
    const newHeight = Math.round(videoTrack.displayHeight * scale);
    if (canvas.width === newWidth && canvas.height === newHeight) return false;
    canvas.width = newWidth;
    canvas.height = newHeight;
    return true;
  }

  // Tells the page that the picture for its last seek is decoded (or that the film has none there),
  // so the clock can start: started on sound alone, the picture began late and dropped frames to catch up.
  function announceReady() {
    if (state.readySeek === null) return;
    post({ type: 'videoReady', seek: state.readySeek });
    state.readySeek = null;
  }

  // A failed read (an expired link, a dropped connection) or decode restarts the picture from the
  // clock's time, as the page does for sound, instead of closing the film at the first error.
  function recoverVideo(generation, error) {
    state.videoFailures += 1;
    if (state.videoFailures > VIDEO_RETRIES) return fail(error);
    console.warn(`background-video engine: video failed, retry ${state.videoFailures} of ${VIDEO_RETRIES}`, error);
    setTimeout(() => {
      if (generation === state.generation && !state.disposed) restartVideo(mediaNow());
    }, 1000 * state.videoFailures);
  }

  async function runProducer(generation, start) {
    let iterator;
    try {
      iterator = videoSink.samples(start);
      for await (const sample of iterator) {
        if (generation !== state.generation || state.disposed) {
          sample.close();
          return;
        }
        state.frames.push(sample);
        state.videoFailures = 0;
        announceReady();
        if (!clock.running) requestRender();
        while (state.frames.length >= queueSize && generation === state.generation && !state.disposed) await frameRoom.wait();
      }
      if (generation === state.generation) {
        state.producerDone = true;
        announceReady();
      }
    } catch (error) {
      if (generation === state.generation && !state.disposed) recoverVideo(generation, error);
    } finally {
      await iterator?.return().catch(() => {});
    }
  }

  async function runReadAhead(generation, start) {
    try {
      let packet = (await packetSink.getKeyPacket(start)) ?? (await packetSink.getFirstPacket());
      // Sizes of the packets between the playhead and the read position, as [timestamp, bytes].
      const pending = [];
      let pendingBytes = 0;
      while (packet && generation === state.generation && !state.disposed) {
        const now = mediaNow();
        while (pending.length && pending[0][0] < now) pendingBytes -= pending.shift()[1];
        readAhead = { seconds: Math.max(0, packet.timestamp - now), bytes: pendingBytes };
        if (packet.timestamp - now > READ_AHEAD_SECONDS || pendingBytes > READ_AHEAD_BYTES) {
          await (clock.running ? sleep(250) : changes.wait());
          continue;
        }
        pending.push([packet.timestamp, packet.byteLength]);
        pendingBytes += packet.byteLength;
        packet = await packetSink.getNextPacket(packet);
      }
    } catch (error) {
      if (!state.disposed) console.error('background-video engine: read-ahead', error);
    }
  }

  // Starts decoding and reading at start, dropping every frame queued for the old position.
  function restartVideo(start) {
    const generation = ++state.generation;
    for (const frame of state.frames) frame.close();
    state.frames = [];
    state.start = start;
    state.producerDone = false;
    state.showFirstFrame = true;
    frameRoom.notify();
    changes.notify();
    runProducer(generation, start);
    runReadAhead(generation, start);
  }

  function requestRender() {
    if (state.rendering || state.disposed) return;
    state.rendering = true;
    nextFrame(render);
  }

  // Draws the latest frame due now. Frames passed over count as dropped; an empty queue while the
  // clock runs counts as starved (the decoder or the network is behind). It runs every frame only
  // while the clock runs; while paused, requestRender draws once.
  function render(now) {
    state.rendering = false;
    if (state.disposed) return;
    if (lastRender && clock.running) stats.maxFrameGap = Math.max(stats.maxFrameGap, now - lastRender);
    lastRender = now;
    const target = clock.running ? mediaNow() : Math.max(clock.mediaTime, state.start);
    let chosen = null;
    while (state.frames.length && state.frames[0].timestamp <= target + 0.004) {
      if (chosen) {
        chosen.close();
        if (clock.running) stats.dropped += 1;
      }
      chosen = state.frames.shift();
    }
    // Paused right after a seek, the first decoded frame is the one to show. Only that one: later
    // paused renders taking frames made the picture keep moving after Pause.
    if (!chosen && !clock.running && state.showFirstFrame && state.frames.length) chosen = state.frames.shift();
    if (chosen) {
      state.showFirstFrame = false;
      const started = performance.now();
      chosen.draw(context, 0, 0, canvas.width, canvas.height);
      const drawTime = performance.now() - started;
      stats.drawTime += drawTime;
      stats.longestDraw = Math.max(stats.longestDraw, drawTime);
      stats.draws += 1;
      chosen.close();
      frameRoom.notify();
      if (starvedSince) {
        stats.longestStarve = Math.max(stats.longestStarve, now - starvedSince);
        starvedSince = 0;
      }
    } else if (clock.running && !state.frames.length && !state.producerDone && !starvedSince) {
      starvedSince = now;
      stats.starved += 1;
    }
    if (clock.running) requestRender();
  }

  // Decodes the chosen audio track from a position, posting chunks tagged with the page's generation.
  async function runAudio(generation, track, from) {
    const iterator = contiguousAudio(new AudioSampleSink(track).samples(from));
    audio = { generation, iterator };
    try {
      for await (const chunk of iterator) {
        if (audio.iterator !== iterator || state.disposed) return;
        post({ type: 'audio', generation, ...chunk }, chunk.channels.map((channel) => channel.buffer));
        while (audio.iterator === iterator && !state.disposed) {
          if (!state.playing) {
            await changes.wait();
            continue;
          }
          const ahead = chunk.timestamp - mediaNow() - AUDIO_AHEAD_SECONDS;
          if (ahead < 0) break;
          await sleep(Math.min(500, ahead * 1000 + 10));
        }
      }
      if (audio.iterator === iterator) post({ type: 'audioEnded', generation });
    } catch (error) {
      if (audio.iterator !== iterator || state.disposed) return;
      // The page restarts audio after a failed read (e.g. a dropped connection).
      post({ type: 'audioFailed', generation, message: String(error?.message ?? error) });
    }
  }
  function stopAudio() {
    audio.iterator?.return().catch(() => {});
    audio = { generation: -1, iterator: null };
    changes.notify();
  }

  sizeCanvas(area);
  restartVideo(0);

  return {
    get disposed() { return state.disposed; },
    clockChanged() {
      changes.notify();
      requestRender();
    },
    setPlaying(playing) {
      state.playing = playing;
      changes.notify();
    },
    // id names the seek in the page's count, and comes back in videoReady.
    seek(time, id) {
      clock.mediaTime = time;
      state.readySeek = id;
      restartVideo(time);
    },
    // Redraws from the clock, e.g. after the tab was hidden and animation frames stopped.
    resync() {
      restartVideo(mediaNow());
    },
    resize(newArea) {
      // Resizing clears the canvas. While playing, the next frame fills it; paused, the frame is decoded again.
      if (sizeCanvas(newArea) && !clock.running) restartVideo(clock.mediaTime);
    },
    startAudio(generation, trackIndex, from) {
      stopAudio();
      const track = audioTracks[trackIndex];
      if (track) runAudio(generation, track, from);
    },
    stopAudio,
    statsLine() {
      const drawAverage = stats.draws ? stats.drawTime / stats.draws : 0;
      const line = `${videoTrack.codec} ${videoTrack.displayWidth}×${videoTrack.displayHeight} · worker · decoded ahead ${state.frames.length}/${queueSize}`
        + ` · downloaded ahead ${readAhead.seconds.toFixed(1)} s (${(readAhead.bytes / 2 ** 20).toFixed(0)} MB)`
        + `\ndropped ${stats.dropped} · starved ${stats.starved} (longest ${Math.round(stats.longestStarve)} ms)`
        + ` · ${stats.draws} frames drawn · longest gap between frames ${Math.round(stats.maxFrameGap)} ms · draw ${drawAverage.toFixed(1)} ms (longest ${Math.round(stats.longestDraw)})`;
      Object.assign(stats, { dropped: 0, starved: 0, longestStarve: 0, maxFrameGap: 0, drawTime: 0, longestDraw: 0, draws: 0 });
      return line;
    },
    dispose() {
      if (state.disposed) return;
      state.disposed = true;
      stopAudio();
      state.generation += 1;
      for (const frame of state.frames) frame.close();
      state.frames = [];
      frameRoom.notify();
      input.dispose();
    },
  };
}

// Messages from the page (playback.js). Each worker plays one file and is terminated with it.
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'open') return await open(data);
    if (data.type === 'clock') {
      Object.assign(clock, { running: data.running, mediaTime: data.mediaTime, epoch: data.epoch });
      return engine?.clockChanged();
    }
    if (!engine) return;
    if (data.type === 'playing') engine.setPlaying(data.playing);
    if (data.type === 'seek') engine.seek(data.time, data.id);
    if (data.type === 'resync') engine.resync();
    if (data.type === 'resize') engine.resize(data.area);
    if (data.type === 'startAudio') engine.startAudio(data.generation, data.track, data.from);
    if (data.type === 'stopAudio') engine.stopAudio();
    if (data.type === 'stats') post({ type: 'stats', line: engine.statsLine() });
    if (data.type === 'dispose') engine.dispose();
  } catch (error) {
    fail(error);
  }
};
