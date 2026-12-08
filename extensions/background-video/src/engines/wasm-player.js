// The Wasm-Player engine (github.com/BigDonke/Wasm-Player e4e41f7, MIT). Its FFmpeg build runs in
// vendor/wasm-player/worker.js, reads the file with range requests and rewraps it into fragmented
// MP4. This module feeds that to Media Source Extensions on a <video>, so the browser decodes the
// picture and plays the sound itself. The buffering, seeking and track logic is ported from
// Wasm-Player's index.html, with its UI, keyboard, subtitle and local-file code left out.

// worker-shim.js loads the unchanged worker.js and adds the Authorization header to its requests.
const WORKER_URL = new URL('./vendor/wasm-player/worker-shim.js', import.meta.url);

const MS = globalThis.MediaSource || globalThis.ManagedMediaSource;
const AHEAD_MAX = 45, BEHIND_MAX = 20;
// Browsers cap a SourceBuffer and past that they silently evict data, including data ahead of the
// playhead. Chromium caps video at about 150 MB and audio at 12 MB, Firefox video at 100 MB. The
// read-ahead is sized from the measured bitrate so each buffer stays under these budgets.
// Firefox also needs every HEVC restart to begin on an IDR picture.
const FIREFOX = /Firefox\//.test(navigator.userAgent);
const BUDGET = { video: FIREFOX ? 60e6 : 80e6, audio: 8e6 };
// Decoded audio is capped at 5.1. FFmpeg writes 7.1 AAC as channel configuration 12, which Chrome's MSE rejects.
const MAX_CH = 6;
const LOST = 'Background video: connection lost';
const NO_IDR = 'Background video: Firefox can only start HEVC video on an IDR frame, and this file has none near this point.';

const supported = (mime) => { try { return MS.isTypeSupported(mime); } catch { return false; } };
const pad2 = (n) => String(n).padStart(2, '0');

const PROFILES = {
  hevc: { 1: 'Main', 2: 'Main 10', 3: 'Main Still', 4: 'RExt' },
  h264: { 66: 'Baseline', 578: 'Baseline', 77: 'Main', 88: 'Extended', 100: 'High', 110: 'High 10', 122: 'High 4:2:2', 244: 'High 4:4:4' },
  av1: { 0: 'Main', 1: 'High', 2: 'Professional' },
  vp9: { 0: 'Profile 0', 1: 'Profile 1', 2: 'Profile 2', 3: 'Profile 3' },
  aac: { 0: 'Main', 1: 'LC', 4: 'HE-AAC', 28: 'HE-AACv2', 22: 'LD', 38: 'ELD' },
  dts: { 20: 'DTS', 30: 'DTS-ES', 40: 'DTS 96/24', 50: 'DTS-HD HRA', 60: 'DTS-HD MA', 61: 'DTS-HD MA + DTS:X', 62: 'DTS-HD MA + DTS:X IMAX', 70: 'DTS Express' },
  eac3: { 30: 'Atmos' },
  truehd: { 30: 'Atmos' },
};
function codecLabel(stream) {
  const profile = (PROFILES[stream.codec] || {})[stream.profile] || '';
  switch (stream.codec) {
    case 'truehd': return /atmos/i.test(profile) ? 'TrueHD Atmos' : 'TrueHD';
    case 'eac3': return /atmos/i.test(profile) ? 'E-AC-3 Atmos' : 'E-AC-3';
    case 'ac3': return 'AC-3';
    case 'dts': return profile || 'DTS';
    case 'hevc': return 'HEVC' + (profile ? ' ' + profile : '');
    case 'h264': return 'H.264' + (profile ? ' ' + profile : '');
    default: return (stream.codec || '?').toUpperCase() + (profile && stream.type === 'audio' ? ' ' + profile : '');
  }
}
function langName(code) {
  if (!code || code === 'und') return '';
  try { return new Intl.DisplayNames([navigator.language], { type: 'language' }).of(code) || code; } catch { return code; }
}
function streamLabel(stream) {
  const parts = [langName(stream.lang), codecLabel(stream)];
  if (stream.type === 'audio') parts.push(stream.layout || stream.channels + 'ch');
  if (stream.title && !parts.includes(stream.title)) parts.push(stream.title);
  if (stream.forced) parts.push('forced');
  return parts.filter(Boolean).join(' · ');
}

/* ---------- codec decisions ---------- */

function videoPlan(stream) {
  if (stream.dv && (stream.dv.profile === 5 || stream.dv.profile === 8)) {
    const codec = `dvh1.${pad2(stream.dv.profile)}.${pad2(stream.dv.level)}`;
    if (supported(`video/mp4; codecs="${codec}"`)) return { mime: `video/mp4; codecs="${codec}"`, dv: 1 };
  }
  if (stream.mse && supported(`video/mp4; codecs="${stream.mse}"`)) return { mime: `video/mp4; codecs="${stream.mse}"`, dv: 0 };
  // Some browsers reject unusual HEVC levels in the string but decode the stream fine
  if (stream.codec === 'hevc') {
    const codec = stream.profile === 2 ? 'hvc1.2.4.L153.B0' : 'hvc1.1.6.L153.B0';
    if (supported(`video/mp4; codecs="${codec}"`)) return { mime: `video/mp4; codecs="${codec}"`, dv: 0 };
  }
  return null;
}

// Spellings of each passthrough codec, tried in order. Safari's MSE accepts Opus and FLAC in MP4
// only as the sample entry names 'Opus' and 'fLaC', while Chromium and Firefox want 'opus' and 'flac'.
function audioCopyCodecs(stream) {
  switch (stream.codec) {
    case 'aac': return [stream.profile === 28 ? 'mp4a.40.29' : stream.profile === 4 ? 'mp4a.40.5' : 'mp4a.40.2'];
    case 'mp3': return ['mp4a.6B'];
    case 'ac3': return ['ac-3'];
    case 'eac3': return ['ec-3'];
    case 'opus': return ['opus', 'Opus'];
    case 'flac': return ['flac', 'fLaC'];
  }
  return [];
}

// mode 0 passes the audio through; mode 1 has the worker decode it and encode AAC (TrueHD, DTS, ...).
function audioPlan(stream) {
  for (const codec of audioCopyCodecs(stream)) {
    if (supported(`audio/mp4; codecs="${codec}"`)) return { mode: 0, mime: `audio/mp4; codecs="${codec}"` };
  }
  return { mode: 1, mime: 'audio/mp4; codecs="mp4a.40.2"' };
}

export async function createPlayer({ url, authorization, signal, onError, onChange, onNotice }) {
  if (!MS) throw new Error('This browser has no Media Source Extensions, so the Wasm-Player engine cannot run.');
  signal?.throwIfAborted();

  const video = document.createElement('video');
  video.style.cssText = 'position:fixed;pointer-events:none;display:none;';
  video.playsInline = true;
  video.disableRemotePlayback = true;
  video.preload = 'auto';
  const listeners = new AbortController();
  const listen = (type, handler) => video.addEventListener(type, handler, { signal: listeners.signal });

  let worker, info, ms, vbuf, abuf, gen = 0, eof = false, pumping = false, firstPump = true;
  const sel = { v: -1, a: -1, dv: 0, aMode: 0, aMime: '', vPlan: null };
  let seekTimer = 0, stallAt = 0, retryTimer = 0, tickTimer = 0, lastRecover = -1;
  let lastStart = { t: -1, at: 0 };
  let noIdrShown = false;
  // wantsPlay is what the page asked for. playBlocked means the browser refused to start the sound
  // without a click (NotAllowedError), and unlock() retries inside one.
  let disposed = false, wantsPlay = false, ended = false, playBlocked = false;
  let audioStreams = [], audioTrackLabels = [], audioIndex = 0;
  let readAhead = null;
  // The pending attach(), so a media error before 'sourceopen' (e.g. a blocked blob: URL) rejects it.
  let attaching = null;
  let opening;
  const opened = new Promise((resolve, reject) => { opening = { resolve, reject }; });

  /* ---------- SourceBuffer queue ---------- */

  class Buf {
    constructor(sourceBuffer, kind) {
      this.sb = sourceBuffer; this.ms = ms; this.q = [];
      this.budget = BUDGET[kind]; this.bytes = 0; this.rate = 0; this.raps = [];
      sourceBuffer.addEventListener('updateend', () => this.next());
    }
    push(op) { this.q.push(op); this.next(); }
    get busy() { return this.sb.updating || this.q.length > 0; }
    // Seconds of media that fit in the budget, from bytes appended since the last restart
    fitSeconds() {
      const buffered = this.sb.buffered;
      const span = buffered.length ? buffered.end(buffered.length - 1) - lastStart.t : 0;
      if (span > 2 && this.bytes) this.rate = this.bytes / span;
      return this.rate ? this.budget / this.rate : 0;
    }
    // Keeps 3/4 of the budget for read-ahead and 1/4 for already played data
    limits() {
      const fit = this.fitSeconds();
      if (!fit) return { ahead: 4, behind: 4 };
      return { ahead: Math.max(4, Math.min(AHEAD_MAX, fit * 0.75)), behind: Math.max(2, Math.min(BEHIND_MAX, fit * 0.25)) };
    }
    // Keeps the buffered media. The restart rewrites its tail from a keyframe at or before the end.
    resume() {
      this.bytes = 0;
      this.push({ abort: true });
    }
    reset() {
      this.q = []; this.bytes = 0; this.raps = [];
      if (this.sb.updating) { try { this.sb.abort(); } catch { /* a remove is running, let it finish */ } }
      this.push({ remove: [0, Infinity] });
      this.push({ abort: true });
    }
    next() {
      if (disposed || this.sb.updating || !this.q.length || this.ms.readyState === 'closed' || video.error) return;
      const op = this.q[0];
      try {
        if (op.append) this.sb.appendBuffer(op.append);
        else if (op.remove) {
          const buffered = this.sb.buffered;
          if (!buffered.length || op.remove[1] <= op.remove[0]) { this.q.shift(); return this.next(); }
          this.sb.remove(op.remove[0], op.remove[1]);
        } else {
          if (op.abort && this.ms.readyState === 'open') this.sb.abort();
          if (op.change) this.sb.changeType(op.change);
          this.q.shift();
          return this.next();
        }
        this.q.shift();
      } catch (error) {
        if (error.name === 'QuotaExceededError') {
          // This browser's cap is lower than the budget. Shrink it, drop played data, retry.
          this.budget *= 0.75;
          const behind = this.raps.length ? this.raps.filter((r) => r <= video.currentTime - 1).pop() || 0 : video.currentTime - 1;
          if (this.sb.buffered.length && this.sb.buffered.start(0) < behind) this.q.unshift({ remove: [0, behind] });
          setTimeout(() => this.next(), 1000);
        } else {
          console.error('background-video (wasm-player):', error);
          this.q.shift();
          this.next();
        }
      }
    }
  }

  /* ---------- worker ---------- */

  const handlers = {
    info(m) {
      opening?.resolve(m.info);
      opening = null;
    },
    whole(m) {
      const mb = (bytes) => Math.round(bytes / 1048576);
      onNotice(`Background video: the server doesn't support range requests, so the whole file loads first. ${mb(m.loaded)}`
        + (m.total ? ` of ${mb(m.total)} MB` : ' MB'), 2000);
    },
    started(m) {
      if (m.gen !== gen || !abuf) return;
      // The browser refused the passthrough audio, so the worker decodes it to AAC instead
      if (m.aMode !== sel.aMode) {
        sel.aMode = m.aMode;
        setAudioMime('audio/mp4; codecs="mp4a.40.2"');
      }
    },
    data(m) {
      if (m.gen !== gen) return;
      pumping = false;
      if (m.v && vbuf) {
        vbuf.bytes += m.v.length;
        // After a resume the new points overlap the kept ones, so keep the list sorted
        if (m.raps.length) vbuf.raps = vbuf.raps.filter((r) => r < m.raps[0]);
        vbuf.raps.push(...m.raps);
        vbuf.push({ append: m.v });
      }
      if (m.a && abuf) { abuf.bytes += m.a.length; abuf.push({ append: m.a }); }
      if (m.eof) eof = true;
      if (m.readError) return retryRead(m.readError);
      tick();
    },
    error(m) {
      if (m.gen !== undefined && m.gen !== gen) return;
      pumping = false;
      if (opening) {
        opening.reject(new Error(m.message));
        opening = null;
      } else {
        onNotice(`Background video: ${m.message}`, 6000);
      }
    },
    readAhead(m) { readAhead = m; },
  };

  function fail(error) {
    if (opening) {
      opening.reject(error);
      opening = null;
    } else if (!disposed) {
      onError(error);
    }
  }

  /* ---------- media setup ---------- */

  function setupStreams() {
    const videoStreams = info.streams.filter((s) => s.type === 'video' && s.codec !== 'mjpeg' && s.codec !== 'png');
    audioStreams = info.streams.filter((s) => s.type === 'audio');
    const pick = (list) => list.find((s) => s.default) || list[0];
    const videoStream = pick(videoStreams);
    if (!videoStream) throw new Error('This file has no video stream.');
    sel.vPlan = videoPlan(videoStream);
    if (!sel.vPlan) throw new Error(`This browser cannot decode ${codecLabel(videoStream)} video.`);
    sel.v = videoStream.index;
    sel.dv = sel.vPlan.dv;
    const audioStream = pick(audioStreams);
    sel.a = audioStream ? audioStream.index : -1;
    audioIndex = audioStream ? audioStreams.indexOf(audioStream) : 0;
    audioTrackLabels = audioStreams.map((s, index) => `${index + 1}. ${streamLabel(s)}`);
    if (audioStream) {
      const plan = audioPlan(audioStream);
      sel.aMode = plan.mode;
      sel.aMime = plan.mime;
    }
  }

  // The workbench CSP has media-src 'self', which blocks blob: URLs, so the MediaSource goes into
  // srcObject, which Safari accepts on the main thread. Chromium and Firefox throw there (Chromium
  // only takes a MediaSourceHandle from a worker), so they get a blob: URL, which needs a CSP that allows it.
  function attachSource(source) {
    try {
      video.srcObject = source;
      return;
    } catch { /* see above */ }
    video.src = URL.createObjectURL(source);
  }

  // Resolves once the SourceBuffers exist and demuxing has started at t.
  function attach(t) {
    const source = (ms = new MS());
    return new Promise((resolve, reject) => {
      attaching = { reject };
      source.addEventListener('sourceopen', () => {
        attaching = null;
        if (video.src.startsWith('blob:')) URL.revokeObjectURL(video.src);
        if (disposed || source !== ms) return resolve();
        if (info.duration > 0) ms.duration = info.duration + info.shift;
        try {
          vbuf = sel.v >= 0 ? new Buf(ms.addSourceBuffer(sel.vPlan.mime), 'video') : null;
          abuf = sel.a >= 0 ? new Buf(ms.addSourceBuffer(sel.aMime), 'audio') : null;
        } catch (error) {
          return reject(new Error('MediaSource refused the stream: ' + error.message));
        }
        if (t > 0) video.currentTime = t;
        start(t);
        if (wantsPlay) playVideo();
        resolve();
      }, { once: true });
      attachSource(source);
    });
  }

  function detachMedia() {
    gen++;
    vbuf = abuf = null;
    video.removeAttribute('src');
    video.srcObject = null;
    video.load();
  }

  function setAudioMime(mime) {
    if (sel.aMime === mime) return;
    sel.aMime = mime;
    if (abuf && abuf.sb.changeType) abuf.push({ change: mime });
  }

  function start(t, keep) {
    lastStart = { t, at: performance.now() };
    noIdrShown = false;
    gen++; eof = false; pumping = false; firstPump = true;
    for (const buf of [vbuf, abuf]) if (buf) keep ? buf.resume() : buf.reset();
    worker.postMessage({
      type: 'start', gen, t, v: sel.v, a: sel.a, aMode: sel.aMode, maxCh: MAX_CH, sub: -1, dv: sel.dv, idr: FIREFOX ? 1 : 0,
    });
    tick();
  }

  // After a failed read the demuxer stays stuck until it seeks. Play on from the buffer and
  // retry every few seconds from where the buffer ends, keeping what is already buffered.
  function retryRead(why) {
    pumping = true;
    console.warn('background-video (wasm-player): read failed, retrying:', why);
    if (bufferedAhead() < 1) {
      const code = /HTTP \d+/.exec(why);
      onNotice(LOST + (code ? ` (${code[0]})` : '') + '. Retrying…', 3500);
    }
    const startedGen = gen;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { if (startedGen === gen && ms) start(video.currentTime + bufferedAhead(), true); }, 3000);
  }

  function switchAudio(streamIndex) {
    if (!info || streamIndex === sel.a || streamIndex < 0) return;
    sel.a = streamIndex;
    const plan = audioPlan(info.streams[streamIndex]);
    sel.aMode = plan.mode;
    if (!abuf) return;
    if (plan.mime !== sel.aMime && !abuf.sb.changeType) {
      // No changeType() in this browser, so rebuild the MediaSource with the new codec
      sel.aMime = plan.mime;
      const t = video.currentTime;
      detachMedia();
      attach(t).catch(fail);
      return;
    }
    start(video.currentTime);
    setAudioMime(plan.mime);
  }

  /* ---------- buffering loop ---------- */

  function bufferedAhead() {
    const buffered = video.buffered, t = video.currentTime;
    for (let i = 0; i < buffered.length; i++) if (buffered.start(i) <= t + 0.5 && buffered.end(i) > t) return buffered.end(i) - t;
    return 0;
  }

  // Seconds buffered past t in one SourceBuffer, up to its last range
  function ownAhead(sourceBuffer, t) {
    const buffered = sourceBuffer.buffered;
    return buffered.length ? buffered.end(buffered.length - 1) - t : 0;
  }

  function inBuffered(t) {
    const buffered = video.buffered;
    for (let i = 0; i < buffered.length; i++) if (buffered.start(i) <= t + 0.1 && t < buffered.end(i) - 0.3) return true;
    return false;
  }

  function tick() {
    if (disposed || !ms || !info || ms.readyState === 'closed') return;
    const t = video.currentTime;
    const bufs = [vbuf, abuf].filter(Boolean);
    if (!bufs.length) return;
    const limits = bufs.map((buf) => buf.limits());
    const ahead = Math.min(...limits.map((limit) => limit.ahead));
    const busy = bufs.some((buf) => buf.q.length > 2);
    // video.buffered is the intersection of all buffers. If one buffer stays empty, the other
    // must still stop at its own limit.
    const full = bufs.some((buf) => ownAhead(buf.sb, t) > ahead + 2);
    if (!pumping && !eof && !busy && !full && bufferedAhead() < ahead) {
      pumping = true;
      worker.postMessage({ type: 'pump', gen, bytes: firstPump ? 1 << 20 : 6 << 20, sec: firstPump ? 1 : 6 });
      firstPump = false;
    }
    if (eof && !pumping && !(vbuf && vbuf.busy) && !(abuf && abuf.busy) && ms.readyState === 'open') {
      try { ms.endOfStream(); } catch { /* still updating */ }
    }
    // Jump small gaps, e.g. at the start or when audio begins slightly after the seek point.
    // In Firefox, HEVC video may begin at the next IDR after the seek point, up to a minute later.
    // A larger hole with data after it means the browser evicted something we still need,
    // so restart demuxing at the playhead once playback has been stuck for a moment.
    if (!inBuffered(t)) {
      if (!stallAt && !video.paused && !video.seeking) stallAt = performance.now();
      const buffered = video.buffered;
      const maxGap = FIREFOX && performance.now() - lastStart.at < 15000 ? 60 : 2;
      if (FIREFOX && vbuf && abuf && !vbuf.sb.buffered.length && ownAhead(abuf.sb, t) > 8 && !noIdrShown) {
        noIdrShown = true;
        onNotice(NO_IDR, 8000);
      }
      for (let i = 0; i < buffered.length; i++) {
        if (buffered.start(i) > t && buffered.start(i) - t < maxGap) { video.currentTime = buffered.start(i) + 0.01; break; }
        if (buffered.start(i) > t && stallAt && performance.now() - stallAt > 1500 && !video.seeking) {
          console.warn('background-video (wasm-player): hole in buffer at', t.toFixed(2), 'restarting');
          stallAt = 0;
          start(t);
          return;
        }
      }
    }
    // Drop played data so the budget is spent on what comes next. A video remove also drops
    // frames up to the next random access point, so it ends on one at or before the cut.
    bufs.forEach((buf, i) => {
      const buffered = buf.sb.buffered;
      let cut = t - limits[i].behind;
      if (buf === vbuf) {
        while (buf.raps.length > 1 && buf.raps[1] <= cut) buf.raps.shift();
        cut = buf.raps.length && buf.raps[0] <= cut ? buf.raps[0] : 0;
      }
      if (!buf.busy && buffered.length && buffered.start(0) < cut - 2) buf.push({ remove: [0, cut] });
    });
  }

  /* ---------- media element events ---------- */

  // A decode error kills the media element. Rebuild it once per position and carry on.
  listen('error', () => {
    if (!ms || !info || disposed) return;
    const t = video.currentTime;
    const message = video.error?.message || `media error ${video.error?.code ?? ''}`.trim();
    if (attaching) {
      const { reject } = attaching;
      attaching = null;
      return reject(new Error(video.src.startsWith('blob:')
        ? `This browser can only attach a MediaSource through a blob: URL, which the page's Content Security Policy blocks (${message}).`
        : `The browser refused the MediaSource (${message}).`));
    }
    console.warn('background-video (wasm-player): media error, rebuilding', message);
    if (Math.abs(t - lastRecover) < 1) return fail(new Error(`Playback failed: ${message}`));
    lastRecover = t;
    detachMedia();
    attach(t).catch(fail);
  });
  listen('waiting', () => { if (!stallAt) stallAt = performance.now(); });
  for (const type of ['playing', 'seeked', 'pause']) listen(type, () => { stallAt = 0; });
  listen('seeking', () => {
    ended = false;
    clearTimeout(seekTimer);
    seekTimer = setTimeout(() => {
      const t = video.currentTime;
      if (!ms || disposed || inBuffered(t)) return;
      if (Math.abs(t - lastStart.t) < 1 && performance.now() - lastStart.at < 5000) return; // already starting there
      start(t);
    }, 150);
  });
  for (const type of ['waiting', 'timeupdate', 'progress']) listen(type, tick);
  listen('ended', () => {
    if (ended) return;
    ended = true;
    onChange();
    onNotice('Finished');
  });

  /* ---------- playback control ---------- */

  function setWantsPlay(value) {
    if (wantsPlay === value) return;
    wantsPlay = value;
    onChange();
  }

  function playVideo() {
    video.play().then(() => { playBlocked = false; }, (error) => {
      // An AbortError only means a pause() or a new source interrupted this play()
      if (error?.name !== 'NotAllowedError' || disposed || !wantsPlay) return;
      if (!playBlocked) onNotice('Click in the editor to start the video', 6000);
      playBlocked = true;
    });
  }

  const shift = () => info?.shift ?? 0;
  const duration = () => {
    if (!info) return 0;
    return info.duration > 0 ? info.duration : Math.max(0, (Number.isFinite(video.duration) ? video.duration : 0) - shift());
  };

  function readAheadLine() {
    if (!readAhead) return 'worker read-ahead …';
    if (!readAhead.on) return 'worker read-ahead off (whole file in memory, or no range support)';
    const mb = (bytes) => (bytes / 1048576).toFixed(1);
    const bytesPerSecond = info?.duration > 0 && readAhead.size > 0 ? readAhead.size / info.duration : 0;
    const seconds = bytesPerSecond ? ` ≈ ${(readAhead.ahead / bytesPerSecond).toFixed(0)} s` : '';
    return `worker read-ahead ${mb(readAhead.ahead)} MB${seconds} of ${mb(readAhead.window)} MB window`
      + ` · cache ${mb(readAhead.cached)} MB · ${readAhead.downloads} downloads`;
  }

  const api = {
    surface: video,
    get videoSize() { return video.videoWidth ? { width: video.videoWidth, height: video.videoHeight } : null; },
    get duration() { return duration(); },
    // The worker shifts every timestamp by info.shift so none is negative; the page sees file time.
    time() { return Math.max(0, video.currentTime - shift()); },
    get playing() { return wantsPlay && !ended; },
    get buffering() { return wantsPlay && !ended && !playBlocked && (video.seeking || video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA); },
    get ended() { return ended; },
    play() {
      if (disposed) return;
      setWantsPlay(true);
      playVideo();
    },
    pause() {
      setWantsPlay(false);
      video.pause();
    },
    // Leaves playback paused at seconds; the page resumes it if wanted.
    seekTo(seconds) {
      if (disposed) return;
      setWantsPlay(false);
      video.pause();
      ended = false;
      const t = Math.min(Math.max(0, Number(seconds) || 0), duration()) + shift();
      // Before the first data the element only records t as its start position and fires no
      // 'seeking', so demuxing has to restart there directly.
      if (video.readyState === HTMLMediaElement.HAVE_NOTHING && ms && !inBuffered(t)) start(t);
      video.currentTime = t;
    },
    resyncVideo() { tick(); },
    // player.js sizes the element and sets its object-fit, so there is nothing to redo here.
    resize() {},
    get audioIndex() { return audioIndex; },
    get audioTrackLabels() { return audioTrackLabels; },
    setAudioTrack(index) {
      if (!audioStreams.length) return 'No playable audio track';
      const count = audioStreams.length;
      audioIndex = ((Number(index) % count) + count) % count;
      switchAudio(audioStreams[audioIndex].index);
      return `Audio ${audioTrackLabels[audioIndex]}`;
    },
    setVolume(volume) {
      video.volume = Math.min(1, Math.max(0, Number(volume) || 0));
      video.muted = false;
    },
    // Called inside a click or key press, where Safari allows starting the sound.
    unlock() {
      if (playBlocked && wantsPlay && !disposed) playVideo();
    },
    takeStatsLine() {
      worker?.postMessage({ type: 'readAhead' });
      if (!info || !sel.vPlan) return 'wasm-player · opening…';
      const videoStream = info.streams[sel.v], audioStream = info.streams[sel.a];
      const quality = video.getVideoPlaybackQuality?.();
      const codec = /codecs="([^"]+)"/.exec(sel.vPlan.mime)?.[1] ?? '';
      const fps = videoStream.fps ? ` ${+videoStream.fps.toFixed(3)} fps` : '';
      const audio = !audioStream ? 'no audio'
        : sel.aMode ? `${codecLabel(audioStream)} ${audioStream.layout || ''} → AAC (decoded in WebAssembly)`
          : `${codecLabel(audioStream)} passthrough`;
      const bufs = [vbuf, abuf].filter(Boolean);
      const ahead = bufs.length ? Math.min(...bufs.map((buf) => buf.limits().ahead)) : 0;
      return `wasm-player · ${codecLabel(videoStream)} ${videoStream.width}×${videoStream.height}${fps} (${codec}) · ${audio}`
        + `\nbuffered ahead ${bufferedAhead().toFixed(1)} s (target ${ahead.toFixed(0)} s)`
        + (quality ? ` · dropped ${quality.droppedVideoFrames}/${quality.totalVideoFrames} frames` : '')
        + `\n${readAheadLine()}`;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      wantsPlay = false;
      gen++;
      clearInterval(tickTimer);
      clearTimeout(seekTimer);
      clearTimeout(retryTimer);
      listeners.abort();
      worker?.terminate();
      worker = null;
      video.pause();
      vbuf = abuf = null;
      ms = null;
      video.removeAttribute('src');
      video.srcObject = null;
      video.load();
      video.remove();
      opening?.reject(new Error('The player was closed.'));
      opening = null;
      attaching?.reject(new Error('The player was closed.'));
      attaching = null;
    },
  };

  // Rejects when signal aborts, and never settles otherwise.
  const aborted = new Promise((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError')), { once: true });
  });
  aborted.catch(() => {});
  signal?.addEventListener('abort', api.dispose, { once: true });

  try {
    worker = new Worker(WORKER_URL, { name: 'background-video-wasm-player' });
    worker.onmessage = ({ data: m }) => { if (!disposed) handlers[m.type]?.(m); };
    worker.onerror = (event) => {
      event.preventDefault();
      fail(new Error(`The Wasm-Player worker failed: ${event.message || 'unknown error'}`));
    };
    worker.postMessage({ type: 'open', src: { url: new URL(url, location.href).href, authorization: authorization || '' } });
    info = await Promise.race([opened, aborted]);
    setupStreams();
    await Promise.race([attach(0), aborted]);
  } catch (error) {
    api.dispose();
    throw error;
  }
  signal?.throwIfAborted();
  tickTimer = setInterval(tick, 250);
  return api;
}
