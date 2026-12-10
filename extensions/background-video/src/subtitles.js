// Text subtitles from an MKV, read over HTTP range requests. mediabunny skips
// subtitle tracks, so this reads the Matroska (EBML) elements itself: the track
// headers, then the Cues index, then only the subtitle blocks near the playhead.
// mkvmerge indexes every subtitle block in the Cues, which is what makes this work;
// a file without such an index reports that instead of showing subtitles.
const ID = {
  Segment: 0x18538067,
  SeekHead: 0x114d9b74,
  SeekID: 0x53ab,
  SeekPosition: 0x53ac,
  Info: 0x1549a966,
  TimestampScale: 0x2ad7b1,
  Tracks: 0x1654ae6b,
  TrackNumber: 0xd7,
  TrackType: 0x83,
  CodecID: 0x86,
  Name: 0x536e,
  Language: 0x22b59c,
  LanguageBCP47: 0x22b59d,
  FlagDefault: 0x88,
  FlagForced: 0x55aa,
  ContentEncodings: 0x6d80,
  ContentCompression: 0x5034,
  ContentCompAlgo: 0x4254,
  ContentCompSettings: 0x4255,
  Cues: 0x1c53bb6b,
  CueTime: 0xb3,
  CueTrackPositions: 0xb7,
  CueTrack: 0xf7,
  CueClusterPosition: 0xf1,
  CueRelativePosition: 0xf0,
  CueDuration: 0xb2,
  Cluster: 0x1f43b675,
  Block: 0xa1,
  BlockDuration: 0x9b,
  SimpleBlock: 0xa3,
};
const SUBTITLE_TRACK = 0x11;
const TEXT_CODECS = { 'S_TEXT/ASS': 'ass', 'S_TEXT/SSA': 'ass', 'S_TEXT/UTF8': 'text', 'S_TEXT/WEBVTT': 'text' };
const HEAD_BYTES = 256 * 1024;
const BLOCK_BYTES = 4096;
const PREFETCH_BEHIND = 8;
const PREFETCH_AHEAD = 45;
const MAX_REQUESTS = 4;
// Lines that started this long before the playhead are not checked for still being on screen.
const LONGEST_LINE = 30;
const textDecoder = new TextDecoder();

// An EBML variable-length integer. IDs keep their length marker bits; sizes don't,
// and a size with every value bit set means "unknown" (returned as -1).
function readVint(bytes, position, keepMarker) {
  const first = bytes[position];
  if (first === undefined) return null;
  let length = 1;
  while (length <= 8 && !(first & (0x80 >> (length - 1)))) length += 1;
  if (length > 8 || position + length > bytes.length) return null;
  let value = keepMarker ? first : first & (0xff >> length);
  let allOnes = value === 0xff >> length;
  for (let index = 1; index < length; index += 1) {
    value = value * 256 + bytes[position + index];
    allOnes &&= bytes[position + index] === 0xff;
  }
  return { value: !keepMarker && allOnes ? -1 : value, length };
}

function readHeader(bytes, position) {
  const id = readVint(bytes, position, true);
  const size = id && readVint(bytes, position + id.length, false);
  if (!size) return null;
  return { id: id.value, start: position, dataStart: position + id.length + size.length, size: size.value };
}

// Yields the complete child elements between start and end; stops at a truncated one.
function* children(bytes, start, end) {
  let position = start;
  while (position < end) {
    const header = readHeader(bytes, position);
    if (!header || header.size < 0 || header.dataStart + header.size > Math.min(end, bytes.length)) return;
    yield header;
    position = header.dataStart + header.size;
  }
}

function fields(bytes, element) {
  const result = new Map();
  for (const child of children(bytes, element.dataStart, element.dataStart + element.size)) {
    if (!result.has(child.id)) result.set(child.id, child);
  }
  return result;
}

const readUint = (bytes, element) => {
  let value = 0;
  for (let index = 0; index < element.size; index += 1) value = value * 256 + bytes[element.dataStart + index];
  return value;
};
const readString = (bytes, element) => textDecoder.decode(bytes.subarray(element.dataStart, element.dataStart + element.size)).replace(/\0+$/, '');

// ASS block payloads are "ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text".
// Drawings (\p1) and positioned signs (\pos, \move) are dropped, because plain text can
// only show dialogue at the bottom; override tags in {…} are removed and \N becomes a line break.
function assText(payload) {
  let text = payload;
  for (let field = 0; field < 8; field += 1) {
    const comma = text.indexOf(',');
    if (comma < 0) return '';
    text = text.slice(comma + 1);
  }
  if (/\{[^}]*\\(p[1-9]|pos\(|move\()/.test(text)) return '';
  return text.replace(/\{[^}]*\}/g, '').replace(/\\[Nn]/g, '\n').replace(/\\h/g, ' ').trim();
}
// SubRip and WebVTT cues can hold HTML tags and entities ("<i>Tom &amp; Jerry</i>"), and some
// carry ASS override tags. An inert parsed document drops the tags and decodes the entities.
const plainText = (payload) => new DOMParser().parseFromString(payload.replace(/\{\\[^}]*\}/g, ''), 'text/html').body.textContent.trim();

async function inflate(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function trackLabel(track) {
  const language = track.language && track.language !== 'und' ? track.language : '';
  const parts = [track.name || language || `Track ${track.number}`];
  if (track.name && language) parts.push(language);
  if (track.forced) parts.push('forced');
  return parts.join(' · ');
}

// Opens url and reads its text subtitle tracks. Returns null when the file isn't
// Matroska or has no text subtitles.
export async function openSubtitles(url, authorization) {
  const headers = authorization ? { Authorization: authorization } : {};
  async function fetchRange(start, length) {
    const response = await fetch(url, { headers: { ...headers, Range: `bytes=${start}-${start + length - 1}` } });
    if (response.status !== 206) {
      response.body?.cancel();
      throw new Error(`the server answered ${response.status} to a range request`);
    }
    return new Uint8Array(await response.arrayBuffer());
  }
  // Fetches a whole element given its absolute position.
  async function fetchElement(position, guess = 64) {
    let bytes = await fetchRange(position, guess);
    const header = readHeader(bytes, 0);
    if (!header || header.size < 0) throw new Error('unreadable element');
    if (header.dataStart + header.size > bytes.length) bytes = await fetchRange(position, header.dataStart + header.size);
    return { bytes, element: readHeader(bytes, 0) };
  }

  const head = await fetchRange(0, HEAD_BYTES);
  const ebml = readHeader(head, 0);
  if (!ebml || ebml.id !== 0x1a45dfa3) return null;
  const segment = readHeader(head, ebml.dataStart + ebml.size);
  if (!segment || segment.id !== ID.Segment) return null;
  const segmentStart = segment.dataStart;

  const seeks = new Map();
  const readSeekHead = (bytes, element) => {
    for (const seek of children(bytes, element.dataStart, element.dataStart + element.size)) {
      const seekFields = fields(bytes, seek);
      const id = seekFields.get(ID.SeekID);
      const position = seekFields.get(ID.SeekPosition);
      if (id && position && !seeks.has(readUint(bytes, id))) seeks.set(readUint(bytes, id), segmentStart + readUint(bytes, position));
    }
  };
  let tracksElement = null;
  let tracksBytes = head;
  let timestampScale = 1e6;
  for (let position = segmentStart; position < head.length;) {
    const header = readHeader(head, position);
    if (!header || header.size < 0 || header.id === ID.Cluster) break;
    const complete = header.dataStart + header.size <= head.length;
    if (complete && header.id === ID.SeekHead) readSeekHead(head, header);
    if (complete && header.id === ID.Tracks) tracksElement = header;
    if (complete && header.id === ID.Info) {
      const scale = fields(head, header).get(ID.TimestampScale);
      if (scale) timestampScale = readUint(head, scale);
    }
    position = header.dataStart + header.size;
  }
  // mkvmerge may put a second SeekHead at the end of the file, listing the Cues.
  const secondSeekHead = seeks.get(ID.SeekHead);
  if (!seeks.has(ID.Cues) && secondSeekHead && secondSeekHead >= head.length) {
    const { bytes, element } = await fetchElement(secondSeekHead, 256);
    readSeekHead(bytes, element);
  }
  if (!tracksElement && seeks.has(ID.Tracks)) {
    const { bytes, element } = await fetchElement(seeks.get(ID.Tracks), 16 * 1024);
    tracksBytes = bytes;
    tracksElement = element;
  }
  if (!tracksElement) return null;

  const tracks = [];
  for (const entry of children(tracksBytes, tracksElement.dataStart, tracksElement.dataStart + tracksElement.size)) {
    const entryFields = fields(tracksBytes, entry);
    /** @param {number} id @param {(bytes: Uint8Array, element: object) => any} [read] */
    const get = (id, read = readUint) => (entryFields.has(id) ? read(tracksBytes, entryFields.get(id)) : undefined);
    const kind = TEXT_CODECS[get(ID.CodecID, readString)];
    if (get(ID.TrackType) !== SUBTITLE_TRACK || !kind) continue;
    let compression = null;
    const encodings = entryFields.get(ID.ContentEncodings);
    if (encodings) {
      for (const encoding of children(tracksBytes, encodings.dataStart, encodings.dataStart + encodings.size)) {
        const compressionElement = fields(tracksBytes, encoding).get(ID.ContentCompression);
        if (!compressionElement) continue;
        const compressionFields = fields(tracksBytes, compressionElement);
        const algorithm = compressionFields.get(ID.ContentCompAlgo);
        const settings = compressionFields.get(ID.ContentCompSettings);
        compression = {
          algorithm: algorithm ? readUint(tracksBytes, algorithm) : 0,
          settings: settings ? tracksBytes.slice(settings.dataStart, settings.dataStart + settings.size) : new Uint8Array(),
        };
      }
    }
    // Only zlib (0) and header stripping (3) are used for text in practice.
    if (compression && ![0, 3].includes(compression.algorithm)) continue;
    const track = {
      number: get(ID.TrackNumber),
      kind,
      name: get(ID.Name, readString),
      // Language defaults to "eng" in Matroska and is then left out of the file.
      language: get(ID.LanguageBCP47, readString) ?? get(ID.Language, readString) ?? 'eng',
      forced: get(ID.FlagForced) === 1,
      isDefault: get(ID.FlagDefault) !== 0,
      compression,
    };
    track.label = trackLabel(track);
    tracks.push(track);
  }
  if (!tracks.length) return null;

  // The Cues are fetched once, when a track is first chosen, and split by track.
  let cuesByTrack = null;
  async function loadCues() {
    if (cuesByTrack) return cuesByTrack;
    if (!seeks.has(ID.Cues)) throw new Error('this file has no index (Cues) to find its subtitles');
    const { bytes, element } = await fetchElement(seeks.get(ID.Cues), 64);
    const wanted = new Set(tracks.map((track) => track.number));
    cuesByTrack = new Map(tracks.map((track) => [track.number, []]));
    for (const point of children(bytes, element.dataStart, element.dataStart + element.size)) {
      let time = 0;
      const positions = [];
      for (const child of children(bytes, point.dataStart, point.dataStart + point.size)) {
        if (child.id === ID.CueTime) time = readUint(bytes, child);
        if (child.id === ID.CueTrackPositions) positions.push(fields(bytes, child));
      }
      for (const position of positions) {
        const trackNumber = position.get(ID.CueTrack) && readUint(bytes, position.get(ID.CueTrack));
        if (!wanted.has(trackNumber) || !position.has(ID.CueClusterPosition) || !position.has(ID.CueRelativePosition)) continue;
        const duration = position.get(ID.CueDuration);
        cuesByTrack.get(trackNumber).push({
          start: (time * timestampScale) / 1e9,
          end: duration ? ((time + readUint(bytes, duration)) * timestampScale) / 1e9 : null,
          cluster: segmentStart + readUint(bytes, position.get(ID.CueClusterPosition)),
          relative: readUint(bytes, position.get(ID.CueRelativePosition)),
          text: undefined,
        });
      }
    }
    for (const cues of cuesByTrack.values()) cues.sort((left, right) => left.start - right.start);
    return cuesByTrack;
  }

  // CueRelativePosition counts from the start of the cluster's data, after its ID and size.
  const clusterDataStarts = new Map();
  async function clusterDataStart(position) {
    if (!clusterDataStarts.has(position)) {
      clusterDataStarts.set(position, fetchRange(position, 12).then((bytes) => {
        const header = readHeader(bytes, 0);
        if (!header || header.id !== ID.Cluster) throw new Error('the subtitle index points outside a cluster');
        return position + header.dataStart;
      }));
    }
    return clusterDataStarts.get(position);
  }

  async function readCue(track, cue) {
    const { bytes, element } = await fetchElement((await clusterDataStart(cue.cluster)) + cue.relative, BLOCK_BYTES);
    let block = element;
    let duration = null;
    if (element.id !== ID.SimpleBlock) {
      const groupFields = fields(bytes, element);
      block = groupFields.get(ID.Block);
      if (groupFields.has(ID.BlockDuration)) duration = (readUint(bytes, groupFields.get(ID.BlockDuration)) * timestampScale) / 1e9;
    }
    if (!block) return '';
    const trackNumber = readVint(bytes, block.dataStart, false);
    // The block header is the track number, a 16-bit relative timestamp and a flags byte.
    let payload = bytes.subarray(block.dataStart + trackNumber.length + 3, block.dataStart + block.size);
    if (track.compression?.algorithm === 3) payload = new Uint8Array([...track.compression.settings, ...payload]);
    if (track.compression?.algorithm === 0) payload = await inflate(payload);
    if (cue.end === null) cue.end = cue.start + (duration ?? 5);
    const text = textDecoder.decode(payload);
    return track.kind === 'ass' ? assText(text) : plainText(text);
  }

  // A chosen track. text(time) returns what to show now and fetches the lines
  // around the playhead in the background, so the first lines after a seek can lag a moment.
  async function selectTrack(index) {
    const track = tracks[index];
    const cues = (await loadCues()).get(track.number);
    if (!cues.length) throw new Error('this file\'s index has no entries for that subtitle track');
    let requests = 0;
    const lastStartingBefore = (time) => {
      let low = 0;
      let high = cues.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (cues[middle].start <= time) low = middle + 1;
        else high = middle;
      }
      return low - 1;
    };
    function prefetch(time) {
      for (let index = Math.max(0, lastStartingBefore(time - PREFETCH_BEHIND)); index < cues.length && requests < MAX_REQUESTS; index += 1) {
        const cue = cues[index];
        if (cue.start > time + PREFETCH_AHEAD) break;
        if (cue.text !== undefined) continue;
        cue.text = null;
        requests += 1;
        readCue(track, cue)
          .then((text) => { cue.text = text; })
          .catch((error) => {
            cue.text = '';
            console.error('background-video: subtitle block', error);
          })
          .finally(() => { requests -= 1; });
      }
    }
    return {
      label: track.label,
      text(time) {
        prefetch(time);
        const lines = [];
        for (let index = lastStartingBefore(time); index >= 0 && cues[index].start > time - LONGEST_LINE; index -= 1) {
          const cue = cues[index];
          if (cue.text && cue.end > time && !lines.includes(cue.text)) lines.unshift(cue.text);
        }
        return lines.join('\n');
      },
    };
  }

  return { tracks: tracks.map((track) => track.label), selectTrack };
}
