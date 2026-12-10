// subtitles.js reads Matroska itself, so this builds a small MKV in memory (one ASS subtitle track,
// one cluster, a Cues index) and serves it over range requests.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { openSubtitles } from '../../extensions/background-video/src/subtitles.js';

const bytesOf = (number, length) => Array.from({ length }, (_, index) => Math.floor(number / 256 ** (length - 1 - index)) % 256);
// An element: its ID as written in the Matroska specification (marker bits included), a 4-byte size, then its content.
function element(id, ...content) {
  const data = content.flat();
  const idLength = id > 0xffffff ? 4 : id > 0xffff ? 3 : id > 0xff ? 2 : 1;
  return [...bytesOf(id, idLength), 0x10 | (data.length >>> 24), ...bytesOf(data.length % 2 ** 24, 3), ...data];
}
const uint = (id, value) => element(id, bytesOf(value, 4));
const text = (id, value) => element(id, [...new TextEncoder().encode(value)]);

const TRACK = 3;
// A file whose only line, "Hello" over "there" in italics, shows from 1 s to 3 s.
function buildFile({ withCues = true } = {}) {
  const block = element(0xa1, [0x80 | TRACK, 0, 0, 0, ...new TextEncoder().encode('0,0,Default,,0,0,0,,{\\i1}Hello\\Nthere')]);
  const blockGroup = element(0xa0, block, uint(0x9b, 2000));
  const clusterTimestamp = uint(0xe7, 0);
  const cluster = element(0x1f43b675, clusterTimestamp, blockGroup);
  const info = element(0x1549a966, uint(0x2ad7b1, 1e6));
  const tracks = element(0x1654ae6b, element(0xae, uint(0xd7, TRACK), uint(0x83, 0x11), text(0x86, 'S_TEXT/ASS'), text(0x536e, 'Signs & Songs'), text(0x22b59c, 'jpn')));
  // The SeekHead's size doesn't depend on the position it holds, so it is built twice.
  const seekHead = (cuesPosition) => element(0x114d9b74, element(0x4dbb, uint(0x53ab, 0x1c53bb6b), uint(0x53ac, cuesPosition)));
  const clusterPosition = seekHead(0).length + info.length + tracks.length;
  const cues = element(0x1c53bb6b, element(0xbb, uint(0xb3, 1000), element(0xb7, uint(0xf7, TRACK), uint(0xf1, clusterPosition), uint(0xf0, clusterTimestamp.length), uint(0xb2, 2000))));
  const segment = [...(withCues ? seekHead(clusterPosition + cluster.length) : []), ...info, ...tracks, ...cluster, ...(withCues ? cues : [])];
  return new Uint8Array([...element(0x1a45dfa3, text(0x4282, 'matroska')), ...element(0x18538067, segment)]);
}

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
// Serves file to range requests, recording each request's headers.
function serve(file) {
  const requests = [];
  globalThis.fetch = async (url, { headers }) => {
    requests.push(headers);
    const [start, end] = /bytes=(\d+)-(\d+)/.exec(headers.Range).slice(1).map(Number);
    return new Response(file.slice(start, end + 1), { status: 206 });
  };
  return requests;
}
// The track's text at time, once the lines near it have been fetched.
async function textAt(track, time) {
  for (let attempt = 0; attempt < 50 && !track.text(time); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  return track.text(time);
}

test('lists the text subtitle tracks and shows a line only between its start and end', async () => {
  const requests = serve(buildFile());
  const subtitles = await openSubtitles('https://media.example.net/film.mkv', 'Basic abc');
  assert.deepEqual(subtitles.tracks, ['Signs & Songs · jpn']);
  const track = await subtitles.selectTrack(0);
  assert.equal(await textAt(track, 1.5), 'Hello\nthere');
  assert.equal(track.text(0.5), '');
  assert.equal(track.text(3.5), '');
  assert.ok(requests.every((headers) => headers.Authorization === 'Basic abc'));
});

test('a file without an index says so when a track is chosen', async () => {
  serve(buildFile({ withCues: false }));
  const subtitles = await openSubtitles('https://media.example.net/film.mkv', '');
  await assert.rejects(subtitles.selectTrack(0), /no index \(Cues\)/);
});

test('a file that is not Matroska has no subtitles', async () => {
  serve(new TextEncoder().encode('....ftypisom, an MP4'));
  assert.equal(await openSubtitles('https://media.example.net/film.mp4', ''), null);
});
