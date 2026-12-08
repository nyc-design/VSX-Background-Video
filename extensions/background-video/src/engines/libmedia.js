// Plays a film with libmedia's AVPlayer (github.com/zhaohappy/libmedia, LGPL, copied unbundled into
// vendor/libmedia by build.mjs). Where the browser's Media Source Extensions take the codecs, libmedia
// remuxes the file to fragmented MP4 in a worker and the browser's own <video> decodes, buffers, keeps
// sync and pauses. Otherwise (e.g. DTS in Safari) libmedia decodes in wasm itself; it has no TrueHD decoder.
// See engines.js for the contract.

// Seconds of the film libmedia reads ahead of the playhead. In MSE mode the <video> plays from this
// buffer, so a busy editor page only delays refilling it.
const PRELOAD_SECONDS = 20;
const LIBMEDIA_URL = new URL('./vendor/libmedia/avplayer.js', import.meta.url).href;
// libmedia's decoders and resamplers, copied from its release (see vendor/libmedia-wasm/README.md).
const WASM_BASE_URL = new URL('./vendor/libmedia-wasm', import.meta.url).href;
const RENDER_MODE = { contain: 0, cover: 1 };

const trackLabel = (stream, index) => [`${index + 1}.`, stream.metadata?.title, stream.metadata?.language].filter(Boolean).join(' ');

// code-server sends the header `media-src 'self'`. libmedia attaches its MediaSource with a worker's
// MediaSourceHandle where the browser has one, else with a blob: URL. Chrome counts both as blob:
// media and refuses them ("rejected by safety check"); Safari takes the handle. So MSE is used only
// where libmedia's own way of attaching works, tried here once with an empty MediaSource, and
// elsewhere libmedia decodes with WebCodecs (or wasm) and draws to a canvas.
const HANDLE_WORKER = 'const source = new MediaSource();'
  + "source.addEventListener('sourceopen', () => postMessage('open'), { once: true });"
  + 'postMessage(source.handle, [source.handle]);';
let mediaSourceAttaches = null;
function canAttachMediaSource() {
  mediaSourceAttaches ??= new Promise((resolve) => {
    if (!window.MediaSource) return resolve(false);
    const video = document.createElement('video');
    let cleanUp = () => {};
    const finish = (attached) => {
      clearTimeout(timer);
      cleanUp();
      video.removeAttribute('src');
      video.srcObject = null;
      resolve(attached);
    };
    const timer = setTimeout(() => finish(false), 2000);
    video.addEventListener('error', () => finish(false), { once: true });
    // The same test libmedia makes (support.workerMSE in @libmedia/common).
    if (typeof window.MediaSourceHandle === 'function') {
      const workerUrl = URL.createObjectURL(new Blob([HANDLE_WORKER], { type: 'text/javascript' }));
      const worker = new Worker(workerUrl);
      cleanUp = () => { worker.terminate(); URL.revokeObjectURL(workerUrl); };
      worker.onerror = () => finish(false);
      worker.onmessage = ({ data }) => {
        if (data === 'open') finish(true);
        else video.srcObject = data;
      };
    } else {
      const source = new MediaSource();
      const sourceUrl = URL.createObjectURL(source);
      cleanUp = () => URL.revokeObjectURL(sourceUrl);
      source.addEventListener('sourceopen', () => finish(true), { once: true });
      video.src = sourceUrl;
    }
  });
  return mediaSourceAttaches;
}

export async function createPlayer({ url, authorization, area, signal, onError, onChange }) {
  const { default: AVPlayer } = await import(/* @vite-ignore */ LIBMEDIA_URL);
  const useMSE = await canAttachMediaSource();
  signal.throwIfAborted();

  const surface = document.createElement('div');
  surface.style.cssText = 'position:fixed;pointer-events:none;display:none;overflow:hidden;';
  // libmedia puts a <video> (MSE) or a <canvas> into the container; both fill it.
  document.body.append(surface);

  const player = new AVPlayer({
    container: surface,
    enableHardware: true,
    enableWorker: true,
    preLoadTime: PRELOAD_SECONDS,
    wasmBaseUrl: WASM_BASE_URL,
    // MSE whenever this page can attach a MediaSource; libmedia also checks isTypeSupported.
    checkUseMSE: () => useMSE,
  });
  const state = { playing: false, wantsPlaying: false, ended: false, disposed: false, fit: area.fit };
  const changed = () => { if (!state.disposed) onChange(); };
  player.on('played', () => { state.playing = true; changed(); });
  player.on('paused', () => { state.playing = false; changed(); });
  player.on('ended', () => { state.playing = false; state.wantsPlaying = false; state.ended = true; changed(); });
  player.on('error', (error) => { if (!state.disposed) onError(error instanceof Error ? error : new Error(String(error?.message ?? error))); });

  const element = () => surface.firstElementChild;
  function applyFit() {
    const child = element();
    if (child) child.style.objectFit = state.fit;
    if (!player.isMSE()) player.setRenderMode(RENDER_MODE[state.fit] ?? 0);
  }

  let audioStreams = [];
  let audioIndex = 0;
  try {
    await player.load(url, authorization ? { http: { headers: { Authorization: authorization } } } : {});
    signal.throwIfAborted();
    audioStreams = player.getStreams().filter((stream) => stream.mediaType === 'Audio');
    const selected = player.getSelectedAudioStreamId();
    audioIndex = Math.max(0, audioStreams.findIndex((stream) => stream.id === selected));
  } catch (error) {
    await player.destroy().catch(() => {});
    surface.remove();
    throw error;
  }

  let started = false;
  let qualityAtLastStats = null;
  const api = {
    surface,
    get videoSize() {
      const stats = player.getStats() ?? {};
      return stats.width > 0 && stats.height > 0 ? { width: stats.width, height: stats.height } : null;
    },
    get duration() { return Number(player.getDuration()) / 1000; },
    time: () => Number(player.currentTime) / 1000,
    get playing() { return state.playing; },
    get buffering() {
      const video = surface.querySelector('video');
      return state.wantsPlaying && Boolean(video) && video.readyState < 3;
    },
    get ended() { return state.ended; },
    async play() {
      if (state.disposed) return;
      state.wantsPlaying = true;
      state.ended = false;
      if (!started) {
        started = true;
        await player.play({ audio: true, video: true });
        applyFit();
      } else {
        await player.play();
      }
    },
    pause() {
      state.wantsPlaying = false;
      if (started) player.pause();
    },
    async seekTo(seconds) {
      state.wantsPlaying = false;
      state.ended = false;
      if (!started) {
        // libmedia seeks once playback has started; play muted, seek, then pause.
        started = true;
        await player.play({ audio: true, video: true });
        applyFit();
      }
      player.pause();
      await player.seek(BigInt(Math.round(seconds * 1000)));
      player.pause();
    },
    resyncVideo() {},
    resize(newArea) {
      state.fit = newArea.fit;
      applyFit();
    },
    get audioIndex() { return audioIndex; },
    get audioTrackLabels() { return audioStreams.map(trackLabel); },
    setAudioTrack(index) {
      if (!audioStreams.length) return 'No playable audio track';
      audioIndex = ((index % audioStreams.length) + audioStreams.length) % audioStreams.length;
      player.selectAudio(audioStreams[audioIndex].id).catch((error) => console.error('background-video libmedia: audio track', error));
      return `Audio ${trackLabel(audioStreams[audioIndex], audioIndex)}`;
    },
    setVolume(volume) { player.setVolume(volume); },
    // libmedia's own recovery after an autoplay block: resumes its AudioContext and unmutes its <video>.
    unlock() { if (state.wantsPlaying) player.resume().catch(() => {}); },
    takeStatsLine() {
      const stats = player.getStats() ?? {};
      const video = surface.querySelector('video');
      const quality = video?.getVideoPlaybackQuality?.();
      let pathLine;
      if (video && quality) {
        const last = qualityAtLastStats ?? quality;
        const ahead = video.buffered.length ? video.buffered.end(video.buffered.length - 1) - video.currentTime : 0;
        pathLine = `<video> (MSE) · buffered ahead ${ahead.toFixed(1)} s · frames ${quality.totalVideoFrames - last.totalVideoFrames} shown, ${quality.droppedVideoFrames - last.droppedVideoFrames} dropped`;
        qualityAtLastStats = { totalVideoFrames: quality.totalVideoFrames, droppedVideoFrames: quality.droppedVideoFrames };
      } else {
        pathLine = `canvas (WebCodecs or wasm decode) · ${stats.videoRenderFramerate ?? '?'} fps rendered · ${stats.videoFrameDropCount ?? 0} dropped in total`;
      }
      return `libmedia ${stats.width ?? '?'}×${stats.height ?? '?'} · ${pathLine}\naudio ${stats.audiocodec ?? ''} · video packets queued ${stats.videoPacketQueueLength ?? '?'}`;
    },
    dispose() {
      if (state.disposed) return;
      state.disposed = true;
      player.destroy().catch(() => {}).finally(() => surface.remove());
    },
  };
  signal.addEventListener('abort', api.dispose, { once: true });
  return api;
}
