# VSX-Background-Video

Two editor extensions for code-server and VS Code Web that draw behind your code:

- [Background Video](extensions/background-video/README.md) (`nyc-design.background-video`) plays a video. Each window plays its own.
- [Background Images](extensions/background-images/README.md) (`nyc-design.background-images`) shows pictures behind any part of the editor. Every window and workspace shows the same ones.

They install separately and don't depend on each other. Each page script keeps its own see-through stylesheet, which only clears the parts its own pictures cover, so a part stays clear while either covers it.

## Layout

```
extensions/background-video/    the video extension (host, side pane, page player)
extensions/background-images/   the images extension (host, side pane, page script)
shared/host/                    installing a page script into workbench.html (page-install.js, also run before the editor starts), loading a pane, atomic writes
shared/page/                    see-through UI, layer order and area tracking used by both page scripts
shared/pane/                    pane CSS and control helpers
test/                           node --test suites for each extension and the shared code
```

## Development

```sh
npm ci
npm test
npm run build     # builds both into extensions/<name>/dist
cd extensions/background-images && npx @vscode/vsce package --no-dependencies
```

## Releases

Pushing a tag `<id>-v<version>` builds every extension and releases the one named, after checking the version against its `package.json`. For example, `nyc-design.background-images-v0.1.0`.
Coder-Workspaces installs each one by naming it in an image manifest's `github` key, e.g. `"nyc-design.background-images": "nyc-design/VSX-Background-Video"`; once the repository has `<id>-v` tags, the installer only reads those.

## Installing the page scripts before the editor starts

Each extension runs a script in the editor page, which only loads the scripts listed in code-server's `workbench.html`.
An extension that adds its script when it activates is too late for the page that is already open, so it would have to ask for a reload.
To avoid that, each VSIX ships `dist/install-page.js`, declared in its `package.json` as `"codeServer": { "installPage": "./dist/install-page.js" }`.
A workspace runs it before code-server starts (Coder-Workspaces' `32-editor-page-scripts.sh` does this for every extension that declares one):

```sh
<code-server>/lib/node <extension>/dist/install-page.js --app-root <code-server>/lib/vscode --user-data-dir ~/.local/share/code-server
```

It is the same code activation runs (`shared/host/page-install.js`), so activation then finds nothing to change and shows no prompt. Background Images' script also fetches the pictures into the editor's image folder.
Without that step, for example after installing a VSIX by hand, activation adds the script and offers one reload.
A block already in `workbench.html` stays where it is: when each extension moved its own block to the end, the two kept moving each other's, and both asked for a reload on every load.
