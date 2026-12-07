// Plays one opened file: the clock, audio scheduling, and the picture on the canvas or through
// native-video.js. Nothing runs while paused: the render loop, the decoders and the read-ahead
// wait for a playback change instead of polling.
//
// Playback runs on three loops, so a slow network read or decode doesn't stall the picture:
// - read-ahead walks the video packets up to READ_AHEAD_SECONDS ahead of the playhead, which keeps
//   UrlSource's download running into its cache (each new range request costs a fresh round trip);
// - the frame producer keeps a few decoded frames queued (VideoSampleSink);
// - render (requestAnimationFrame) draws the frame due at the next screen refresh, then closes it.
// Audio is decoded about a second ahead and scheduled on the AudioContext, whose clock leads.
// The clock only runs while decoded audio covers it (see followAudio).
import { createNativeVideo } from './native-video.js';
import { contiguousBuffers } from './audio-timeline.js';
import { createWakeup, sleep } from './common.js';

// The byte cap bounds memory: UrlSource's cache (CACHE_BYTES, in player.js) must hold the read-ahead
// plus what's being decoded, e.g. 30 s of a 24 Mbit/s 4K file is about 90 MB.
const READ_AHEAD_SECONDS = 30;
const READ_AHEAD_BYTES = 96 * 2 ** 20;
// Starting, or running dry, waits until this much sound is decoded.
const AUDIO_START_SECONDS = 0.5;
// How far ahead of the clock audio is decoded.
const AUDIO_AHEAD_SECONDS = 1;
// While playing, how often the clock checks that decoded audio still covers it.
const FOLLOW_MS = 100;
// 4K frames hold scarce hardware decoder surfaces, so fewer are queued.
const queueSizeFor = (track) => (track.displayWidth * track.displayHeight > 2.5e6 ? 3 : 6);

// The canvas is only as large as its area on screen in device pixels (never larger than the video),
// keeping the aspect ratio. A 4K frame drawn into a 3024-pixel-wide MacBook window needs 40% fewer
// pixels, which saves both memory and drawing time. Returns whether the size changed.
function sizeCanvas(canvas, videoTrack, rect, fit) {
  const coverScale = Math.max(rect.width / videoTrack.displayWidth, rect.height / videoTrack.displayHeight);
  const containScale = Math.min(rect.width / videoTrack.displayWidth, rect.height / videoTrack.displayHeight);
  const scale = Math.min(1, (fit === 'cover' ? coverScale : containScale) * window.devicePixelRatio) || 1;
  const width = Math.round(videoTrack.displayWidth * scale);
  const height = Math.round(videoTrack.displayHeight * scale);
  if (canvas.width === width && canvas.height === height) return false;
  canvas.width = width;
  canvas.height = height;
  return true;
}

// audio is { context, output }: the page's AudioContext and the node sound goes to.
// nativeType is the MSE MIME type when the video plays through videoElement, else null and the
// picture goes to canvas, sized for area ({ rect, fit }).
// onChange is called when playback starts or stops, including at the end of the film.
export async function createPlayer({ media, input, videoTrack, audioTracks, nativeType, audio, canvas, videoElement, area, signal, onError, onChange, onNotice }) {
  const { AudioBufferSink, EncodedPacketSink, VideoSampleSink } = media;
  const { context } = audio;
  const duration = await input.computeDuration();
  signal.throwIfAborted();
  const videoSink = new VideoSampleSink(videoTrack);
  const packetSink = new EncodedPacketSink(videoTrack);
  const queueSize = queueSizeFor(videoTrack);
  const frameInterval = 1 / 60;
  let audioIndex = 0;
  let audioSink = audioTracks.length ? new AudioBufferSink(audioTracks[0]) : null;

  // generation changes on every seek; loops from an older generation stop and close what they hold.
  // playing is what the viewer asked for; clockRunning is whether media time advances.
  const playback = { playing: false, clockRunning: false, ended: false, startTime: 0, timeAtStart: 0, generation: 0, disposed: false };
  // changes wakes the loops waiting while paused; frameRoom wakes the producer when a frame is used.
  const changes = createWakeup();
  const frameRoom = createWakeup();
  let frames = [];
  // The timestamp of the newest decoded frame, e.g. 12.5 while the producer is at 12.5 s.
  let decodedUpTo = 0;
  let producerDone = false;
  let readAhead = { seconds: 0, bytes: 0 };
  let renderRequest = 0;
  let followTimer = null;
  // Decoded audio waiting to play, as { buffer, timestamp, node }. Pausing stops the
  // nodes but keeps the buffers and the iterator, so resuming is instant.
  let audioIterator = null;
  let audioQueue = [];
  let audioEnded = false;
  // Counters for the stats overlay, reset each time they're taken.
  const stats = { dropped: 0, starved: 0, longestStarve: 0, maxFrameGap: 0, drawTime: 0, draws: 0 };
  let starvedSince = 0;
  let lastRender = 0;

  // The AudioContext time being heard at a performance.now() moment. Safari's currentTime moves in
  // coarse steps, so the offset between the two clocks is smoothed, and reset when it jumps.
  let clockOffset = null;
  function contextTimeAt(performanceNow) {
    const stamp = context.getOutputTimestamp?.();
    const raw = stamp?.performanceTime > 0
      ? stamp.contextTime - stamp.performanceTime / 1000
      : context.currentTime - performance.now() / 1000;
    clockOffset = clockOffset === null || Math.abs(raw - clockOffset) > 0.05 ? raw : clockOffset + 0.05 * (raw - clockOffset);
    return clockOffset + performanceNow / 1000;
  }
  const time = () => (playback.clockRunning ? context.currentTime - playback.startTime + playback.timeAtStart : playback.timeAtStart);
  // The media time on screen at a performance.now() moment, following the audio being heard.
  const mediaTimeAt = (performanceNow) => (playback.clockRunning ? contextTimeAt(performanceNow) - playback.startTime + playback.timeAtStart : playback.timeAtStart);

  const native = nativeType && await createNativeVideo({
    media,
    element: videoElement,
    videoTrack,
    mimeType: nativeType,
    duration,
    clock: { get playing() { return playback.clockRunning; }, heardTime: () => mediaTimeAt(performance.now()) },
    signal,
    onError,
  });
  const drawingContext = native ? null : canvas.getContext('2d', { alpha: false });

  async function runProducer(generation, start) {
    let iterator;
    try {
      iterator = videoSink.samples(start);
      for await (const sample of iterator) {
        if (generation !== playback.generation || playback.disposed) {
          sample.close();
          return;
        }
        frames.push(sample);
        decodedUpTo = sample.timestamp;
        // While paused, the frame for the playhead (after a seek, say) is drawn once.
        if (!playback.clockRunning) requestRender();
        while (frames.length >= queueSize && generation === playback.generation && !playback.disposed) await frameRoom.wait();
      }
      if (generation === playback.generation) producerDone = true;
    } catch (error) {
      if (!playback.disposed && generation === playback.generation) onError(error);
    } finally {
      try { await iterator?.return(); } catch (caught) {
        if (!playback.disposed && generation === playback.generation) onError(caught);
      }
    }
  }

  async function runReadAhead(generation, start) {
    try {
      let packet = (await packetSink.getKeyPacket(start)) ?? (await packetSink.getFirstPacket());
      // Sizes of the packets between the playhead and the read position, as [timestamp, bytes].
      const pending = [];
      let pendingBytes = 0;
      while (packet && generation === playback.generation && !playback.disposed) {
        const now = time();
        while (pending.length && pending[0][0] < now) pendingBytes -= pending.shift()[1];
        readAhead = { seconds: Math.max(0, packet.timestamp - now), bytes: pendingBytes };
        if (packet.timestamp - now > READ_AHEAD_SECONDS || pendingBytes > READ_AHEAD_BYTES) {
          // The playhead only moves while the clock runs.
          await (playback.clockRunning ? sleep(250) : changes.wait());
          continue;
        }
        pending.push([packet.timestamp, packet.byteLength]);
        pendingBytes += packet.byteLength;
        packet = await packetSink.getNextPacket(packet);
      }
    } catch (error) {
      if (!playback.disposed) console.error('background-video: read-ahead', error);
    }
  }

  // Starts decoding and reading from timeAtStart, dropping everything queued for the old position.
  function restartVideo() {
    if (native) return native.seek(playback.timeAtStart);
    const generation = ++playback.generation;
    for (const frame of frames) frame.close();
    frames = [];
    decodedUpTo = playback.timeAtStart;
    producerDone = false;
    frameRoom.notify();
    changes.notify();
    runProducer(generation, playback.timeAtStart);
    runReadAhead(generation, playback.timeAtStart);
  }

  function scheduleBuffer(entry) {
    const startAt = playback.startTime + entry.timestamp - playback.timeAtStart;
    const offset = Math.max(0, context.currentTime - startAt);
    if (offset >= entry.buffer.duration) return;
    const node = context.createBufferSource();
    node.buffer = entry.buffer;
    node.connect(audio.output);
    node.start(Math.max(startAt, context.currentTime), offset);
    entry.node = node;
  }

  function dropPlayedAudio() {
    const now = time();
    audioQueue = audioQueue.filter((entry) => entry.timestamp + entry.buffer.duration > now);
  }

  async function runAudio(iterator) {
    try {
      for await (const { buffer, timestamp } of iterator) {
        if (iterator !== audioIterator || playback.disposed) return;
        const entry = { buffer, timestamp, node: null };
        audioQueue.push(entry);
        if (playback.clockRunning) scheduleBuffer(entry);
        else followAudio();
        // Stay about a second ahead of the clock, and hold while paused.
        while (iterator === audioIterator && !playback.disposed) {
          if (!playback.playing) {
            await changes.wait();
            continue;
          }
          const ahead = timestamp - time() - AUDIO_AHEAD_SECONDS;
          if (ahead < 0) break;
          await sleep(Math.min(500, ahead * 1000 + 10));
        }
        dropPlayedAudio();
      }
      if (iterator === audioIterator) {
        audioEnded = true;
        followAudio();
      }
    } catch (error) {
      if (playback.disposed || iterator !== audioIterator) return;
      // A failed read (e.g. a dropped connection) would otherwise leave the film silent until the next seek.
      console.error('background-video: audio, restarting', error);
      onNotice(`Background video: audio failed (${error?.message ?? error}), retrying`, 5000);
      await sleep(1000);
      if (iterator !== audioIterator || playback.disposed) return;
      resetAudio();
      if (playback.playing) startAudio(time());
    }
  }

  function startAudio(from) {
    audioIterator = contiguousBuffers(audioSink.buffers(from));
    runAudio(audioIterator);
  }

  function silenceAudio() {
    for (const entry of audioQueue) {
      entry.node?.stop();
      entry.node = null;
    }
  }

  // A seek or a track change needs audio from a new position, so the decoded queue is dropped.
  function resetAudio() {
    audioIterator?.return().catch(() => {});
    audioIterator = null;
    silenceAudio();
    audioQueue = [];
    audioEnded = false;
    changes.notify();
  }

  // Audio is the clock, so the clock waits for decoded sound instead of running on without it.
  // Otherwise a slow read (e.g. a Blu-ray remux over a link barely faster than its bitrate)
  // leaves every audio buffer arriving after its time: it is dropped, and the film plays silent.
  const audioAhead = () => {
    const last = audioQueue.at(-1);
    return last ? last.timestamp + last.buffer.duration - time() : 0;
  };
  function startClock() {
    playback.startTime = context.currentTime;
    playback.clockRunning = true;
    lastRender = 0;
    for (const entry of audioQueue) scheduleBuffer(entry);
    native?.play();
    requestRender();
    changes.notify();
  }
  function stopClock() {
    playback.timeAtStart = time();
    playback.clockRunning = false;
    silenceAudio();
    native?.pause();
    changes.notify();
  }
  function followAudio() {
    if (!playback.playing || playback.disposed) return;
    const needsAudio = Boolean(audioSink) && !audioEnded;
    if (!playback.clockRunning && (!needsAudio || audioAhead() >= AUDIO_START_SECONDS)) startClock();
    else if (playback.clockRunning && needsAudio && audioAhead() <= 0) stopClock();
  }

  function finish() {
    playback.ended = true;
    stopPlaying();
    onNotice('Finished');
  }

  // Returns whether playback was running.
  function stopPlaying() {
    if (!playback.playing) return false;
    if (playback.clockRunning) stopClock();
    playback.playing = false;
    clearInterval(followTimer);
    followTimer = null;
    changes.notify();
    onChange();
    return true;
  }

  // runAudio can sit in a slow read, so running dry is also checked on a timer. The canvas path
  // notices the end of the film in render; the native path notices it here.
  function whilePlaying() {
    followAudio();
    if (native && playback.clockRunning && time() >= duration - 0.05) finish();
  }

  function requestRender() {
    if (!renderRequest && !native && !playback.disposed) renderRequest = requestAnimationFrame(render);
  }

  // Draws the latest frame due by the next screen refresh. Frames passed over are counted as dropped;
  // an empty queue while playing counts as starved (the decoder or the network is behind).
  // It runs every frame only while the clock runs; while paused, requestRender draws once.
  function render(now) {
    renderRequest = 0;
    if (playback.disposed) return;
    if (lastRender && playback.clockRunning) stats.maxFrameGap = Math.max(stats.maxFrameGap, now - lastRender);
    lastRender = now;
    const target = mediaTimeAt(now) + (playback.clockRunning ? frameInterval : 0);
    if (playback.clockRunning && target >= duration && producerDone && !frames.length) {
      finish();
      return;
    }
    let chosen = null;
    // A quarter-frame of tolerance keeps a frame that is due right at the refresh from flickering a frame late.
    while (frames.length && frames[0].timestamp <= target + frameInterval / 4) {
      if (chosen) {
        chosen.close();
        if (playback.clockRunning) stats.dropped += 1;
      }
      chosen = frames.shift();
    }
    if (chosen) {
      const started = performance.now();
      chosen.draw(drawingContext, 0, 0, canvas.width, canvas.height);
      stats.drawTime += performance.now() - started;
      stats.draws += 1;
      chosen.close();
      frameRoom.notify();
      if (starvedSince) {
        stats.longestStarve = Math.max(stats.longestStarve, now - starvedSince);
        starvedSince = 0;
      }
    } else if (playback.clockRunning && !frames.length && !producerDone && !starvedSince) {
      starvedSince = now;
      stats.starved += 1;
    }
    if (playback.clockRunning) requestRender();
  }

  const api = {
    duration,
    time,
    get playing() { return playback.playing; },
    get buffering() { return playback.playing && !playback.clockRunning; },
    get ended() { return playback.ended; },
    // The stats overlay's text since the last call.
    takeStatsLine() {
      const drawAverage = stats.draws ? stats.drawTime / stats.draws : 0;
      const videoLine = native ? native.takeStatsLine() : `canvas · decoded ahead ${frames.length}/${queueSize}`
        + ` · downloaded ahead ${readAhead.seconds.toFixed(1)} s (${(readAhead.bytes / 2 ** 20).toFixed(0)} MB)`
        + `\ndropped ${stats.dropped} · starved ${stats.starved} (longest ${Math.round(stats.longestStarve)} ms)`
        + ` · longest gap between frames ${Math.round(stats.maxFrameGap)} ms · draw ${drawAverage.toFixed(1)} ms`;
      Object.assign(stats, { dropped: 0, starved: 0, longestStarve: 0, maxFrameGap: 0, drawTime: 0, draws: 0 });
      return `${videoTrack.codec} ${videoTrack.displayWidth}×${videoTrack.displayHeight} · ${videoLine}`
        + `\naudio ${audioTracks[audioIndex]?.codec ?? 'none'} · ${audioQueue.length} buffers queued · output latency ${Math.round((context.outputLatency ?? context.baseLatency ?? 0) * 1000)} ms`;
    },
    play() {
      if (playback.playing || playback.disposed) return;
      playback.playing = true;
      if (audioSink && !audioIterator) startAudio(playback.timeAtStart);
      dropPlayedAudio();
      followTimer = setInterval(whilePlaying, FOLLOW_MS);
      followAudio();
      changes.notify();
      onChange();
    },
    pause() {
      // A decoder that fell behind the sound would otherwise decode its whole backlog while
      // paused, only to reach the playhead. Starting again there decodes one group of pictures.
      if (stopPlaying() && !native && decodedUpTo < playback.timeAtStart - 1) restartVideo();
    },
    // Leaves playback paused at seconds; the page resumes it if wanted.
    seekTo(seconds) {
      stopPlaying();
      resetAudio();
      playback.timeAtStart = Math.min(Math.max(0, seconds), duration);
      playback.ended = false;
      restartVideo();
    },
    // Redraws from the current time, e.g. after the tab was hidden (requestAnimationFrame stops).
    resyncVideo() {
      if (native) return;
      if (playback.clockRunning) {
        playback.timeAtStart = time();
        playback.startTime = context.currentTime;
      }
      restartVideo();
    },
    // Fits the canvas to a new area, e.g. { rect: { width: 1512, height: 900 }, fit: 'cover' }.
    // Resizing clears the canvas, so the current frame is decoded again.
    resize({ rect, fit }) {
      if (!native && sizeCanvas(canvas, videoTrack, rect, fit)) api.resyncVideo();
    },
    get audioIndex() { return audioIndex; },
    audioTrackLabels: audioTracks.map((track, index) => `${index + 1}. ${track.codec} ${track.numberOfChannels}ch ${track.languageCode ?? ''}`.trim()),
    setAudioTrack(index) {
      if (!audioTracks.length) return 'No playable audio track';
      const wasPlaying = stopPlaying();
      resetAudio();
      audioIndex = ((index % audioTracks.length) + audioTracks.length) % audioTracks.length;
      audioSink = new AudioBufferSink(audioTracks[audioIndex]);
      if (wasPlaying) api.play();
      return `Audio ${api.audioTrackLabels[audioIndex]}`;
    },
    dispose() {
      if (playback.disposed) return;
      stopPlaying();
      playback.disposed = true;
      resetAudio();
      playback.generation += 1;
      for (const frame of frames) frame.close();
      frames = [];
      frameRoom.notify();
      cancelAnimationFrame(renderRequest);
      native?.dispose();
    },
  };

  signal.addEventListener('abort', api.dispose, { once: true });
  if (signal.aborted) { api.dispose(); signal.throwIfAborted(); }
  if (native) native.start(playback.timeAtStart);
  else {
    sizeCanvas(canvas, videoTrack, area.rect, area.fit);
    restartVideo();
  }
  return api;
}
