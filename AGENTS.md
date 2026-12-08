# Agent notes

Build, test and layout: [README.md](README.md). How the video player works: [extensions/background-video/README.md](extensions/background-video/README.md#how-it-works).

- Measure video smoothness in real browsers, not headless Linux ones. Playwright's Chromium and WebKit on Linux stop a worker's VideoFrame drawing (and WebKit its decoding) while the page's main thread is blocked; Safari and Chrome on a Mac keep drawing. Use a probe page that posts its results back for real Safari.
- Never test against the user's live code-server; use an isolated code-server with its own `--user-data-dir` and `--extensions-dir`.
