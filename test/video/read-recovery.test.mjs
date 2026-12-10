import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReadRecovery } from '../../extensions/background-video/src/read-recovery.js';

const PAGE = 'https://code.example.com';
const refused = new TypeError('Load failed');

test('a source on another origin that never answered is given up at once, so the film fails instead of hanging', () => {
  const recovery = createReadRecovery({ pageOrigin: PAGE, isOnline: () => true, fetchFn: async () => { throw refused; } });
  assert.equal(recovery.getRetryDelay(1, refused, 'https://media.example.net/film.mkv'), null);
});

test('once the source has answered, a failed read is a dropped connection and is retried without end', async () => {
  const recovery = createReadRecovery({ pageOrigin: PAGE, isOnline: () => true, fetchFn: async () => 'response' });
  assert.equal(await recovery.fetchFn('https://media.example.net/film.mkv', {}), 'response');
  const delays = [1, 2, 3, 4, 5, 6, 40].map((attempt) => recovery.getRetryDelay(attempt, refused, 'https://media.example.net/film.mkv'));
  assert.deepEqual(delays, [0.5, 1, 2, 4, 8, 8, 8]);
});

test('before the first answer, the editor\'s own origin and an offline browser get a few tries', () => {
  const sameOrigin = createReadRecovery({ pageOrigin: PAGE, isOnline: () => true, fetchFn: async () => { throw refused; } });
  assert.deepEqual([1, 2, 3].map((attempt) => sameOrigin.getRetryDelay(attempt, refused, `${PAGE}/samples/film.mkv`)), [1, 1, null]);
  const offline = createReadRecovery({ pageOrigin: PAGE, isOnline: () => false, fetchFn: async () => { throw refused; } });
  assert.deepEqual([1, 2, 3].map((attempt) => offline.getRetryDelay(attempt, refused, 'https://media.example.net/film.mkv')), [1, 1, null]);
});

test('a failed request does not count as an answer', async () => {
  const recovery = createReadRecovery({ pageOrigin: PAGE, isOnline: () => true, fetchFn: async () => { throw refused; } });
  await assert.rejects(recovery.fetchFn('https://media.example.net/film.mkv', {}));
  assert.equal(recovery.getRetryDelay(1, refused, 'https://media.example.net/film.mkv'), null);
});
