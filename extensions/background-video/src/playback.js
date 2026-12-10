// The page's half of playing one file: the audio clock and sound, while engine-worker.js reads,
// decodes and draws the picture in a Worker. The page only receives decoded audio (a few chunks a
// second) and schedules it on the AudioContext, whose clock leads. Scheduled audio keeps playing
// while the editor is busy, so it is scheduled AUDIO_AHEAD_SECONDS ahead (see engine-worker.js).
//
// The clock starts once the picture for the current position is decoded, and only runs while decoded
// audio covers it (see followAudio). Each clock change is posted to the worker as a mapping from media
// time to wall time, which the worker runs on by itself.

import { WORKER_POLICY } from './common.js';

// Starting, or running dry, waits until this much sound is decoded.
const AUDIO_START_SECONDS = 0.5;
// Starting waits this long at most for the picture after an open or a seek; then the sound starts
// without it, as it did before the clock waited for the picture.
const VIDEO_START_WAIT_MS = 3000;
// While playing, how often the clock checks that decoded audio still covers it, and re-posts the mapping.
const FOLLOW_MS = 250;
const WORKER_URL = new URL('./engine-worker.js', import.meta.url);
/** @type {WorkerOptions} */
const WORKER_OPTIONS = { type: 'module', name: 'background-video' };

// Starts the engine Worker. A browser takes its URL as it is. The desktop app's page refuses a plain
// URL with a TypeError, so there the URL comes from the WORKER_POLICY Trusted Types policy, which
// makes this one URL only. A policy can be created once, so it is kept.
let workerPolicy = null;
function startWorker() {
  try {
    return new Worker(WORKER_URL, WORKER_OPTIONS);
  } catch (error) {
    if (!(error instanceof TypeError) || !globalThis.trustedTypes) throw error;
    workerPolicy ??= globalThis.trustedTypes.createPolicy(WORKER_POLICY, {
      createScriptURL(url) {
        if (url !== WORKER_URL.href) throw new TypeError(`${WORKER_POLICY} only makes the engine worker's URL`);
        return url;
      },
    });
    return new Worker(workerPolicy.createScriptURL(WORKER_URL.href), WORKER_OPTIONS);
  }
}

// Opens url in a new engine Worker drawing to its own canvas, player.surface (sized for area, { rect, fit }).
// audio is { context, output }: the page's AudioContext and the node sound goes to.
// onChange is called when playback starts or stops, including at the end of the film.
export async function createPlayer({ url, authorization, audio, area, signal, onError, onChange, onNotice }) {
  const { context } = audio;
  const worker = startWorker();
  const send = (message, transfer) => worker.postMessage(message, transfer);
  let opened;
  const openedPromise = new Promise((resolve, reject) => { opened = { resolve, reject }; });
  let statsLine = '';

  const playback = { playing: false, clockRunning: false, ended: false, startTime: 0, timeAtStart: 0, disposed: false };
  // audioGeneration changes on every seek or track change; chunks from an older one are dropped.
  let audioGeneration = 0;
  let audioIndex = 0;
  let audioRunning = false;
  let audioEnded = false;
  // Decoded audio waiting to play, as { buffer, timestamp, node }. Pausing stops the nodes but
  // keeps the buffers, so resuming is instant.
  let audioQueue = [];
  let followTimer = null;
  let audioTrackLabels = [];
  let duration = 0;
  let videoSize = null;
  // The worker answers each seek (counted in videoSeek; 0 is the open) with videoReady once its
  // picture is decoded. videoAsked is when the page started waiting for that answer.
  let videoSeek = 0;
  let videoReadySeek = -1;
  let videoAsked = performance.now();
  let audioDelay = 0;
  const videoReady = () => videoReadySeek === videoSeek || performance.now() - videoAsked >= VIDEO_START_WAIT_MS;

  // The AudioContext time being heard at a performance.now() moment. Safari's currentTime moves in
  // coarse steps, so the offset between the two clocks is smoothed, and reset when it jumps.
  // WebKit's getOutputTimestamp() reports performanceTime at twice the real rate (7095 ms after
  // 3.5 s), so a stamp is only used when its performanceTime is close to performance.now().
  let clockOffset = null;
  function contextTimeAt(performanceNow) {
    const stamp = context.getOutputTimestamp?.();
    const raw = stamp?.performanceTime > 0 && Math.abs(stamp.performanceTime - performance.now()) < 250
      ? stamp.contextTime - stamp.performanceTime / 1000
      : context.currentTime - performance.now() / 1000;
    clockOffset = clockOffset === null || Math.abs(raw - clockOffset) > 0.05 ? raw : clockOffset + 0.05 * (raw - clockOffset);
    return clockOffset + performanceNow / 1000;
  }
  // Sound leads the clock. A film without sound follows wall time instead, so it also plays while
  // the AudioContext is suspended (Safari suspends it until the first click).
  const clockSeconds = () => (audioTrackLabels.length ? context.currentTime : performance.now() / 1000);
  const time = () => (playback.clockRunning ? clockSeconds() - playback.startTime + playback.timeAtStart : playback.timeAtStart);
  // Tells the worker which media time is heard now; it runs the clock on from there.
  function postClock() {
    const now = performance.now();
    const clockNow = audioTrackLabels.length ? contextTimeAt(now) : now / 1000;
    // audioDelay holds the picture back to meet sound that is heard late, e.g. through Bluetooth.
    const mediaTime = playback.clockRunning ? clockNow - playback.startTime + playback.timeAtStart - audioDelay : playback.timeAtStart;
    send({ type: 'clock', running: playback.clockRunning, mediaTime, epoch: performance.timeOrigin + now });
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
  function receiveAudio({ generation, timestamp, sampleRate, channels }) {
    if (generation !== audioGeneration || playback.disposed) return;
    const buffer = new AudioBuffer({ numberOfChannels: channels.length, sampleRate, length: channels[0].length });
    channels.forEach((samples, channel) => buffer.copyToChannel(samples, channel));
    const entry = { buffer, timestamp, node: null };
    audioQueue.push(entry);
    if (playback.clockRunning) scheduleBuffer(entry);
    else followAudio();
    dropPlayedAudio();
  }
  function startAudio(from) {
    audioRunning = true;
    send({ type: 'startAudio', generation: audioGeneration, track: audioIndex, from });
  }
  function silenceAudio() {
    for (const entry of audioQueue) {
      entry.node?.stop();
      entry.node = null;
    }
  }
  // A seek or a track change needs audio from a new position, so the decoded queue is dropped.
  function resetAudio() {
    audioGeneration += 1;
    audioRunning = false;
    send({ type: 'stopAudio' });
    silenceAudio();
    audioQueue = [];
    audioEnded = false;
  }

  // Audio is the clock, so the clock waits for decoded sound instead of running on without it.
  // Otherwise a slow read (e.g. a Blu-ray remux over a link barely faster than its bitrate)
  // leaves every audio buffer arriving after its time: it is dropped, and the film plays silent.
  const audioAhead = () => {
    const last = audioQueue.at(-1);
    return last ? last.timestamp + last.buffer.duration - time() : 0;
  };
  function startClock() {
    playback.startTime = clockSeconds();
    playback.clockRunning = true;
    for (const entry of audioQueue) scheduleBuffer(entry);
    postClock();
  }
  function stopClock() {
    playback.timeAtStart = time();
    playback.clockRunning = false;
    silenceAudio();
    postClock();
  }
  function followAudio() {
    if (!playback.playing || playback.disposed) return;
    const needsAudio = audioTrackLabels.length > 0 && !audioEnded;
    if (!playback.clockRunning && (!needsAudio || audioAhead() >= AUDIO_START_SECONDS) && videoReady()) startClock();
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
    send({ type: 'playing', playing: false });
    clearInterval(followTimer);
    followTimer = null;
    onChange();
    return true;
  }
  function whilePlaying() {
    followAudio();
    if (playback.clockRunning) {
      postClock();
      if (time() >= duration - 0.05) finish();
    }
  }

  worker.onmessage = ({ data }) => {
    if (data.type === 'opened') opened.resolve(data);
    if (data.type === 'videoReady') {
      videoReadySeek = data.seek;
      followAudio();
    }
    if (data.type === 'audio') receiveAudio(data);
    if (data.type === 'audioEnded' && data.generation === audioGeneration) {
      audioEnded = true;
      followAudio();
    }
    if (data.type === 'audioFailed' && data.generation === audioGeneration) {
      // A failed read (e.g. a dropped connection) would otherwise leave the film silent until the next seek.
      onNotice(`Background video: audio failed (${data.message}), retrying`, 5000);
      setTimeout(() => {
        if (playback.disposed) return;
        resetAudio();
        if (playback.playing) startAudio(time());
      }, 1000);
    }
    if (data.type === 'stats') statsLine = data.line;
    if (data.type === 'error') {
      opened.reject(new Error(data.message));
      if (!playback.disposed) onError(new Error(data.message));
    }
  };
  worker.onerror = (event) => {
    event.preventDefault();
    const error = new Error(event.message || 'the video engine failed to start');
    opened.reject(error);
    if (!playback.disposed) onError(error);
  };

  const areaOf = ({ rect, fit }) => ({ width: rect.width, height: rect.height, devicePixelRatio: window.devicePixelRatio, fit });
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:fixed;pointer-events:none;display:none;object-fit:cover;';
  const offscreen = canvas.transferControlToOffscreen();
  send({ type: 'open', url, authorization, canvas: offscreen, area: areaOf(area) }, [offscreen]);

  const api = {
    surface: canvas,
    get videoSize() { return videoSize; },
    get duration() { return duration; },
    time,
    get playing() { return playback.playing; },
    get buffering() { return playback.playing && !playback.clockRunning; },
    get ended() { return playback.ended; },
    // The stats overlay's text since the last call; the worker answers with the next one.
    takeStatsLine() {
      send({ type: 'stats' });
      return `${statsLine || '…'}\naudio ${audioQueue.length} chunks queued (${Math.max(0, audioAhead()).toFixed(1)} s)`
        + ` · output latency ${Math.round((context.outputLatency ?? context.baseLatency ?? 0) * 1000)} ms`;
    },
    play() {
      if (playback.playing || playback.disposed) return;
      playback.playing = true;
      send({ type: 'playing', playing: true });
      if (audioTrackLabels.length && !audioRunning) startAudio(playback.timeAtStart);
      dropPlayedAudio();
      followTimer = setInterval(whilePlaying, FOLLOW_MS);
      followAudio();
      onChange();
    },
    pause() {
      stopPlaying();
    },
    // Leaves playback paused at seconds; the page resumes it if wanted.
    seekTo(seconds) {
      stopPlaying();
      resetAudio();
      playback.timeAtStart = Math.min(Math.max(0, seconds), duration);
      playback.ended = false;
      postClock();
      videoSeek += 1;
      videoAsked = performance.now();
      send({ type: 'seek', time: playback.timeAtStart, id: videoSeek });
    },
    // seconds the picture is held back, e.g. 0.18 for headphones that play 180 ms late.
    setAudioDelay(seconds) {
      if (seconds === audioDelay) return;
      audioDelay = seconds;
      postClock();
    },
    // Redraws from the current time, e.g. after the tab was hidden (animation frames stop).
    resyncVideo() {
      postClock();
      send({ type: 'resync' });
    },
    // Fits the canvas to a new area, e.g. { rect: { width: 1512, height: 900 }, fit: 'cover' }.
    resize(newArea) {
      send({ type: 'resize', area: areaOf(newArea) });
    },
    get audioIndex() { return audioIndex; },
    get audioTrackLabels() { return audioTrackLabels; },
    setAudioTrack(index) {
      if (!audioTrackLabels.length) return 'No playable audio track';
      const wasPlaying = stopPlaying();
      resetAudio();
      audioIndex = ((index % audioTrackLabels.length) + audioTrackLabels.length) % audioTrackLabels.length;
      if (wasPlaying) api.play();
      return `Audio ${audioTrackLabels[audioIndex]}`;
    },
    dispose() {
      if (playback.disposed) return;
      stopPlaying();
      resetAudio();
      playback.disposed = true;
      send({ type: 'dispose' });
      // The worker's dispose closes its frames and downloads; terminating it afterwards frees the rest.
      setTimeout(() => worker.terminate(), 1000);
    },
  };

  signal.addEventListener('abort', api.dispose, { once: true });
  try {
    const info = await openedPromise;
    videoAsked = performance.now();
    duration = info.duration;
    videoSize = info.videoSize;
    audioTrackLabels = info.audioTrackLabels;
  } catch (error) {
    api.dispose();
    throw error;
  }
  signal.throwIfAborted();
  return api;
}
