# Background Video

Plays a video behind your code in code-server and VS Code Web, so you can watch a show while you work.

MKV and MP4 files with H.264 or HEVC video work, including in Safari, which can't play MKV in a `<video>` element.
Audio can be AAC, Opus, AC-3, E-AC-3, DTS or TrueHD. MPEG-2 and VC-1 video don't play, because browsers have no decoder for them.

## Use

Open the **Background Video** view in the activity bar, paste the file's URL and press **Open**.
For Basic auth, use `https://user:password@host/path`.
The first time, the extension adds its player to the editor page and asks you to reload.
Click or type anywhere in the editor once to start the sound, because browsers only allow audio after a user gesture in the page.

The pane has play/pause, skip, a seek bar, volume, opacity, fit (cover or contain), area (full window or editor only), the audio track and **See-through UI**.
Changes apply immediately and are saved as `backgroundVideo.*` settings. The position is saved per URL in the browser, so a reload resumes where you left off.

| Shortcut | Command |
|---|---|
| `Ctrl+Alt+P` | Play/pause |
| `Ctrl+Alt+.` | Forward 30 seconds |
| `Ctrl+Alt+,` | Back 10 seconds |

The status bar button also plays and pauses. Every action is in the Command Palette under "Background Video".

## See-through UI

With **See-through UI** on (the default), the video is drawn behind the editor and the theme's background colors are made transparent, so your theme doesn't tint the picture.
Borders keep the panes apart, and syntax colors, menus, dialogs and hovers keep your theme's colors.
Opacity then works as the video's brightness. This only changes CSS in the page; your settings and theme are untouched.
With it off, the video is drawn over the UI at the chosen opacity, which works with any theme.

## Cross-origin sources

The page reads the file with `fetch`. Unless the file comes from the editor's own origin, the server must send CORS headers allowing it.
Most media servers don't. In Safari, turn on **Settings › Developer › Disable cross-origin restrictions** while watching, and turn it off afterwards.
The Developer tab appears after **Settings › Advanced › Show features for web developers** is on.
The editor's CSP only allows `https:` URLs from other origins.

## How it works

- The extension copies a bundled player into the editor's `out/vs/code/browser/workbench/background-video/` folder.
  It also adds a `<script>` tag to `workbench.html`, which the page's `script-src 'self'` CSP allows.
  An editor update restores `workbench.html`, and the next activation adds the tag again.
- The player uses [mediabunny](https://mediabunny.dev) to read the file with HTTP range requests and to decode it with WebCodecs.
  It draws the frames to a canvas and plays the audio through Web Audio, so it needs no `<video>` element and no CSP change.
  Audio formats that WebCodecs can't decode use mediabunny's WebAssembly decoders, which load only when a file needs one.
- The pane is a webview, a frame inside the editor page. It sends controls to the player with `postMessage`, and the player answers with its time, duration and tracks.
- Settings and keyboard commands reach the page through `state.json` next to the player, which it checks twice a second.
- **Background Video: Remove Player from Editor** removes the tag and the folder.

## Development

```sh
npm ci
npx @vscode/vsce package --no-dependencies   # runs build.mjs (esbuild) through vscode:prepublish
```

Pushing a `v*` tag builds the VSIX and attaches it to a GitHub release.
