// Background Video's entry point for Wasm-Player's worker. It loads worker.js unchanged and adds two
// things around it, so the upstream files stay byte-identical (see PATCHES.md):
// 1. The 'open' message's src.authorization goes into an Authorization header on every request for
//    src.url, for WebDAV links with Basic auth. Requests for anything else (ff.wasm) are left alone.
// 2. A { type: 'readAhead' } message is answered with the state of worker.js's read-ahead cache.
'use strict';
(() => {
  let media = { url: '', authorization: '' };
  // Added before worker.js sets onmessage, so this listener sees each 'open' before worker.js does.
  self.addEventListener('message', ({ data }) => {
    if (data?.type === 'open' && data.src) media = { url: String(data.src.url ?? ''), authorization: String(data.src.authorization ?? '') };
    if (data?.type === 'readAhead') self.postMessage({ type: 'readAhead', ...readAheadState() });
  });
  const needsAuthorization = (url) => Boolean(media.authorization) && String(url) === media.url;

  const requestUrls = new WeakMap();
  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function open(method, url, ...rest) {
    requestUrls.set(this, url);
    return nativeOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function send(body) {
    if (needsAuthorization(requestUrls.get(this))) this.setRequestHeader('Authorization', media.authorization);
    return nativeSend.call(this, body);
  };
  const nativeFetch = self.fetch;
  if (typeof nativeFetch === 'function') {
    self.fetch = function fetch(input, init = {}) {
      if (!needsAuthorization(input)) return nativeFetch.call(self, input, init);
      const headers = new Headers(init.headers);
      headers.set('Authorization', media.authorization);
      return nativeFetch.call(self, input, { ...init, headers });
    };
  }

  // worker.js's top-level let/const (pf, cached, size, cachedUntil) live in the worker's shared
  // global scope, so they are readable here once importScripts has run it.
  function readAheadState() {
    try {
      const ahead = pf.on && pf.pos >= 0 ? cachedUntil(pf.pos) - pf.pos : 0; // eslint-disable-line no-undef
      return { on: pf.on, ahead, window: pf.limit, cached, size, downloads: pf.flights.size }; // eslint-disable-line no-undef
    } catch {
      return { on: false };
    }
  }
})();
importScripts('worker.js');
