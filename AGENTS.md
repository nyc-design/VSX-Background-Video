# Agent notes

Build, test and layout: [README.md](README.md). How the video player works: [extensions/background-video/README.md](extensions/background-video/README.md#how-it-works).

- Measure video smoothness in real browsers, not headless Linux ones. Playwright's Chromium and WebKit on Linux stop a worker's VideoFrame drawing (and WebKit its decoding) while the page's main thread is blocked; Safari and Chrome on a Mac keep drawing. Use a probe page that posts its results back for real Safari.
- Never test against the user's live code-server; use an isolated code-server with its own `--user-data-dir` and `--extensions-dir`.
- The two extensions must stay independent: no commands, events or shared page state between them. Each page script makes its own `createSeeThrough(owner)`; only the fixed `Z_INDEX` levels are shared.
- The built-in worker is the only player. libmedia and Wasm-Player (0.9) lagged the editor in Safari fullscreen and were removed; don't change the worker path without measuring in real Safari.
- No extension may need a reload in a Coder workspace: page scripts are installed before code-server starts by `dist/install-page.js` (root README). Keep an unchanged `workbench.html` block in place, or the two extensions prompt in turn.
