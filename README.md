# VSX-Background-Video

Two editor extensions for code-server and VS Code Web that draw behind your code:

- [Background Video](extensions/background-video/README.md) (`nyc-design.background-video`) plays a video. Each window plays its own.
- [Background Images](extensions/background-images/README.md) (`nyc-design.background-images`) shows pictures behind any part of the editor. Every window and workspace shows the same ones.

They install separately and work together: both page scripts join one shared stage, which merges what each covers into one see-through stylesheet.

## Layout

```
extensions/background-video/    the video extension (host, side pane, page player)
extensions/background-images/   the images extension (host, side pane, page script)
shared/host/                    installing a page script into workbench.html, loading a pane, atomic writes
shared/page/                    the stage, see-through UI and area tracking used by both page scripts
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
