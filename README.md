# VSX-Background-Video

Three editor extensions for code-server, VS Code Web and VS Code desktop that draw behind your code:

- [Background Video](extensions/background-video/README.md) (`nyc-design.background-video`) plays a video. Each window plays its own.
- [Background Images](extensions/background-images/README.md) (`nyc-design.background-images`) shows pictures behind any part of the editor. Every window shows the same ones, unless a folder is given its own.
- [Background Particles](extensions/background-particles/README.md) (`nyc-design.background-particles`) draws moving particles in a worker, which react to the mouse pointer.

They install separately and don't depend on each other. Each page script keeps its own see-through stylesheet, which only clears the parts its own pictures cover, so a part stays clear while any of them covers it.
Their layers are ordered by fixed levels in `shared/page/z-index.js`: behind the UI, a full-window image, a part's image, the video, then the particles. Version 0.12.4 of Video and 0.3.4 of Images moved to these levels, so update all three together.

## Layout

```
extensions/background-video/    the video extension (host, side pane, page player)
extensions/background-images/   the images extension (host, side pane, page script)
extensions/background-particles/ the particles extension (host, side pane, page script)
shared/host/                    installing a page script into workbench.html (page-install.js), loading a pane, atomic writes
shared/page/                    see-through UI, layer order and area tracking used by the page scripts
shared/pane/                    pane CSS, control helpers and adding a page script to the open page
test/                           node --test suites for each extension and the shared code
```

## Development

```sh
npm ci
npm test
npm run lint      # ESLint
npm run typecheck # TypeScript reads the JavaScript sources; nothing is emitted
npm run build     # builds every extension into extensions/<name>/dist
cd extensions/background-images && npx @vscode/vsce package --no-dependencies
```

`npm run test:code-server` starts its own code-server on port 13399 and opens it in headless Chromium (`npx playwright install chromium` once).
The check fails when the page no longer has an element the page scripts select, for example after a code-server update renames a part.
The same command runs `test/shared/see-through-webview.spec.mjs`, which needs a browser's CSS: it checks the colors See-through gives an extension pane.
`CODE_SERVER=/path/to/bin/code-server` picks another code-server than the one on `PATH`.
CI runs the check against the latest code-server on every push and once a week.

## Releases

Pushing a tag `<id>-v<version>` builds every extension and releases the one named, after checking the version against its `package.json`. For example, `nyc-design.background-images-v0.1.0`.
Each release carries that extension's VSIX, so an installer that reads GitHub releases can pick one extension by its `<id>-v` tag prefix.

## Page scripts without a reload

Each extension runs a script in the editor page, which only loads the scripts listed in the editor's `workbench.html`.
Activation copies the script next to `workbench.html` and adds its `<script>` tag there, which covers the editor's later page loads (`shared/host/page-install.js`).
The page that is already open gets the script from the extension's side pane instead: in code-server the pane's frame has the page's origin, so the pane adds the same `<script type="module">` to the page (`shared/pane/page-script.js`).
So the video player starts when the Background Video pane opens, as it did before, and the pictures appear when the Background Images pane opens.
The pane skips a page that already loaded the script, so a window never runs two copies.
After an extension update, a window that is still open keeps running the build it loaded, which works with the new pane; the pane's status line says the new version starts at the window's next reload, and nothing asks for one.
In VS Code Web and VS Code desktop the pane can't reach the page, because their webviews are cross-origin. There the pane greets the page instead, and a page that runs the script answers.
Only a page that never answers gets an offer to reload, once. That happens the first time the extension is used, and after an editor update has replaced `workbench.html`; an extension update doesn't ask.
A block already in `workbench.html` stays where it is: when each extension moved its own block to the end, they kept moving each other's.

## Floating windows

"Move Editor into New Window" opens a floating window. The workbench opens it as a blank page, copies the main window's stylesheets into it and allows no scripts there. So See-through UI's rules arrive in it, but nothing else of an extension does. Background Images and Background Particles therefore draw a floating window's layers from the main window's page script (`shared/page/floating-windows.js`):

- The page script learns of a floating window by seeing `window.open` return it. The call, its arguments and its result pass through unchanged, and a popup without the workbench's container is left alone.
- The layers are made by the main window's document and placed in the floating one, because the workbench makes a floating window's `createElement` throw.
- A floating window shows what its main window shows: the same images, changing picture together, and the same particle settings on its own canvas and worker.
- See-through UI clears a webview in a floating window, such as a Markdown preview moved there, the way it clears one in the main window.
- A floating window opened before an extension's page script first ran gets its layers after a reload of the main window.

Background Video doesn't draw in floating windows yet, so with its See-through UI on they show the window's black.

## Editors

The extensions use only the editor's own extension API and files, so they need nothing from the machine or service that hosts the editor.

- **code-server**: no reload at any point (see above).
- **VS Code Web** (`code serve-web`, the VS Code server): one reload the first time and after each editor update. See-through UI leaves extension panes their colors, because those webviews come from another origin.
- **VS Code desktop**: `workbench.html` is in `resources/app/out/vs/code/electron-browser/workbench/`, and the extensions run in the local extension host, also in a remote window. Four things differ:
  - The app folder must be writable by you. A system-wide install owned by root or an administrator refuses the write, and the extension says so.
  - VS Code checks its own files at start-up, so it shows "Your Code installation appears to be corrupt" once and may add "[Unsupported]" to the title, as it does for any extension that edits `workbench.html`. The extensions don't touch VS Code's checksums to hide that.
  - One **Reload Window** is needed the first time and after each VS Code update.
  - The page accepts a Worker's URL only from a Trusted Types policy named in `workbench.html`, so Background Video adds its policy name, `backgroundVideo`, to that list, and **Remove Player from Editor** takes it out. The policy makes the player's own worker URL and nothing else.

  Desktop was checked with VS Code 1.150 on Linux. macOS and Windows weren't.
