# VSX-Background-Video

Two editor extensions for code-server and VS Code Web that draw behind your code:

- [Background Video](extensions/background-video/README.md) (`nyc-design.background-video`) plays a video. Each window plays its own.
- [Background Images](extensions/background-images/README.md) (`nyc-design.background-images`) shows pictures behind any part of the editor. Every window and workspace shows the same ones.

They install separately and don't depend on each other. Each page script keeps its own see-through stylesheet, which only clears the parts its own pictures cover, so a part stays clear while either covers it.

## Layout

```
extensions/background-video/    the video extension (host, side pane, page player)
extensions/background-images/   the images extension (host, side pane, page script)
shared/host/                    installing a page script into workbench.html (page-install.js), loading a pane, atomic writes
shared/page/                    see-through UI, layer order and area tracking used by both page scripts
shared/pane/                    pane CSS, control helpers and adding a page script to the open page
test/                           node --test suites for each extension and the shared code
```

## Development

```sh
npm ci
npm test
npm run lint      # ESLint
npm run typecheck # TypeScript reads the JavaScript sources; nothing is emitted
npm run build     # builds both into extensions/<name>/dist
cd extensions/background-images && npx @vscode/vsce package --no-dependencies
```

`npm run test:code-server` starts its own code-server on port 13399 and opens it in headless Chromium (`npx playwright install chromium` once).
The check fails when the page no longer has an element the page scripts select, for example after a code-server update renames a part.
The same command runs `test/shared/see-through-webview.spec.mjs`, which needs a browser's CSS: it checks the colors See-through gives an extension pane.
`CODE_SERVER=/path/to/bin/code-server` picks another code-server than the one on `PATH`.
CI runs the check against the latest code-server on every push and once a week.

## Releases

Pushing a tag `<id>-v<version>` builds every extension and releases the one named, after checking the version against its `package.json`. For example, `nyc-design.background-images-v0.1.0`.
Coder-Workspaces installs each one by naming it in an image manifest's `github` key, e.g. `"nyc-design.background-images": "nyc-design/VSX-Background-Video"`; once the repository has `<id>-v` tags, the installer only reads those.

## Page scripts without a reload

Each extension runs a script in the editor page, which only loads the scripts listed in code-server's `workbench.html`.
Activation copies the script next to `workbench.html` and adds its `<script>` tag there, which covers the editor's later page loads (`shared/host/page-install.js`).
The page that is already open gets the script from the extension's side pane instead: in code-server the pane's frame has the page's origin, so the pane adds the same `<script type="module">` to the page (`shared/pane/page-script.js`).
So the video player starts when the Background Video pane opens, as it did before, and the pictures appear when the Background Images pane opens.
The pane skips a page that already loaded the script, so a window never runs two copies.
After an extension update, a window that is still open keeps running the build it loaded, which works with the new pane; the pane's status line says the new version starts at the window's next reload, and nothing asks for one.
Where the pane can't reach the page, as in VS Code Web, whose webviews are cross-origin, the extension offers one reload instead.
A block already in `workbench.html` stays where it is: when each extension moved its own block to the end, the two kept moving each other's.
