// The playback engines player.js can use, chosen by backgroundVideo.engine. Each module exports
//   createPlayer({ url, authorization, audio, area, signal, onError, onChange, onNotice }) → Promise<player>
// where audio is { context, output } (the page's AudioContext and gain node; engines that play sound
// through a <video> may ignore it), area is { rect: { width, height }, fit: 'cover' | 'contain' },
// and onChange is called whenever playback starts or stops, including at the end of the film.
// The player it resolves to has:
//   surface            the element showing the picture; player.js positions, sizes and stacks it
//   videoSize          { width, height } of the picture once known, else null
//   duration, time()   seconds
//   playing, buffering, ended
//   play(), pause()
//   seekTo(seconds)    leaves playback paused; player.js resumes it if wanted
//   resyncVideo()      after the tab was hidden
//   resize(area)       the area changed (same shape as area above)
//   audioIndex, audioTrackLabels, setAudioTrack(index) → label shown to the user
//   setVolume(volume)  0–1
//   unlock()           called inside a click or key press, where Safari allows starting sound
//   takeStatsLine()    text for the stats overlay
//   dispose()
export const ENGINES = {
  worker: () => import('./playback.js'),
  libmedia: () => import('./engines/libmedia.js'),
  'wasm-player': () => import('./engines/wasm-player.js'),
};
export const DEFAULT_ENGINE = 'libmedia';
