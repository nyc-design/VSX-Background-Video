# Wasm-Player, vendored

These files come from https://github.com/BigDonke/Wasm-Player at commit e4e41f7.

| File | Origin |
|---|---|
| `worker.js`, `ff.js`, `ff.wasm` | Upstream, byte-identical |
| `LICENSE` | Upstream MIT licence for the player code |
| `licenses/FFmpeg-LGPL-2.1.txt` | Upstream. `ff.js` and `ff.wasm` contain FFmpeg (LGPL 2.1 or later); `build/build.sh` upstream holds the exact FFmpeg version and configuration |
| `worker-shim.js` | Added by Background Video (not upstream) |

## Patches

No upstream file is patched.

`worker-shim.js` is the worker that `src/engines/wasm-player.js` starts. It loads the unchanged `worker.js` with `importScripts` and adds two things around it:

1. **Authorization header.** The engine sends `src: { url, authorization }` in the existing `open` message. The shim adds `Authorization` to each XHR and `fetch` that `worker.js` makes for `src.url`, for example a WebDAV link with Basic auth. Other requests, such as the one for `ff.wasm`, are left alone.
2. **Read-ahead stats.** A `{ type: 'readAhead' }` message is answered with the state of `worker.js`'s read-ahead cache. The shim reads `pf`, `cached`, `size` and `cachedUntil` from the worker's shared global scope. `worker.js` ignores the message.

To update, copy the new upstream `worker.js`, `ff.js`, `ff.wasm`, `LICENSE` and `licenses/` over these files. Then check that `worker.js` still makes its requests with `XMLHttpRequest`/`fetch` on `src.url`, and that the read-ahead names above still exist.
