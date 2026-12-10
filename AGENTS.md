# Agent notes

Build, test and layout: [README.md](README.md). How the video player works: [extensions/background-video/README.md](extensions/background-video/README.md#how-it-works).

- Measure video smoothness in real browsers, not headless Linux ones. Playwright's Chromium and WebKit on Linux stop a worker's VideoFrame drawing (and WebKit its decoding) while the page's main thread is blocked; Safari and Chrome on a Mac keep drawing. Use a probe page that posts its results back for real Safari.
- Never test against the user's live code-server; use an isolated code-server with its own `--user-data-dir` and `--extensions-dir`.
- The two extensions must stay independent: no commands, events or shared page state between them. Each page script makes its own `createSeeThrough(owner)`; only the fixed `Z_INDEX` levels are shared.
- The built-in worker is the only player. libmedia and Wasm-Player (0.9) lagged the editor in Safari fullscreen and were removed; don't change the worker path without measuring in real Safari.
- The audio decoders run in workers started by the player's worker. Safari 27.2 kept them decoding through a 6 s page block (measured 2026-12-10), so don't move them into the player's worker for that reason.
- The worker has no `window`, so mediabunny's own retry never gives up on an unreachable host there; `read-recovery.js` decides the retries instead.
- A selector for a workbench element belongs in the stylesheet `seeThroughRules` builds or in `partSelector`, because `test/code-server/workbench.spec.mjs` checks those against a real code-server. A selector that matches only in a passing state (an open notification, say) is listed in that file's `NOT_SHOWN_HERE`.
- No extension may need a reload: each pane adds its page script to the open page (`shared/pane/page-script.js`, root README), and no Coder-Workspaces start-up step is wanted. Keep an unchanged `workbench.html` block in place.
