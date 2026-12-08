# Agent notes

Build, test and layout: [README.md](README.md). How the video player works: [extensions/background-video/README.md](extensions/background-video/README.md#how-it-works).

- Measure video smoothness in real browsers, not headless Linux ones. Playwright's Chromium and WebKit on Linux stop a worker's VideoFrame drawing (and WebKit its decoding) while the page's main thread is blocked; Safari and Chrome on a Mac keep drawing. Use a probe page that posts its results back for real Safari.
- Never test against the user's live code-server; use an isolated code-server with its own `--user-data-dir` and `--extensions-dir`.
- After reinstalling into a running code-server, restart it: it keeps serving the old `workbench.html` (old player script URL) from memory.
- Headless Linux WebKit has no `MediaSourceHandle`, so libmedia there falls back to a `blob:` URL that the workbench CSP blocks; only a real Mac Safari shows the libmedia MSE path.
