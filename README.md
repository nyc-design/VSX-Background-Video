# Background View

Plays a video behind your code in code-server and VS Code Web, so you can watch a show while you work. It can also show images, or rotate through them, behind any part of the editor.

MKV and MP4 files with H.264 or HEVC video work, including in Safari, which can't play MKV in a `<video>` element.
Audio can be AAC, Opus, FLAC, AC-3, E-AC-3, DTS or TrueHD. MPEG-2 and VC-1 video don't play, because browsers have no decoder for them.

## Use

Open the **Background View** view in the activity bar, paste the file's URL in the **Player** pane and press the play icon (or Enter).
For Basic auth, use `https://user:password@host/path`, or add the server to the **Library**.
The first time, the extension adds its player to the editor page and asks you to reload.
Click or type anywhere in the editor once to start the sound, because browsers only allow audio after a user gesture in the page.

The Player pane uses VS Code's own controls ([vscode-elements](https://vscode-elements.github.io)) and codicons, so it follows your theme.
It has play/pause, skip, a seek bar, and collapsible **Display** (opacity, See-through UI, fit, area, playback stats), **Audio** (volume, track), **Subtitles** and **Images** sections.
Display and volume changes apply immediately and are saved as `backgroundVideo.*` settings, which every window shares.

Each browser window plays its own video. Opening, pausing or seeking in one window doesn't affect another, even on another device.
A reload resumes the window's video, and the position is saved per file in the browser.
A duplicated tab starts with nothing playing.

| Shortcut | Action |
|---|---|
| `Ctrl+Alt+P` | Play/pause |
| `Ctrl+Alt+.` | Forward 30 seconds |
| `Ctrl+Alt+,` | Back 10 seconds |

The page handles these itself, so they only reach the window you're typing in. They are physical keys (on a Mac, `Alt` is Option), and `backgroundVideo.shortcuts` changes them.
The status bar button also plays and pauses. Every action is in the Command Palette under "Background View".
The extension was called Background Video before images were added. Its id, commands and `backgroundVideo.*` settings keep that name, so nothing needs migrating.

## Subtitles

The **Subtitles** list shows the MKV's text subtitle tracks (ASS/SSA, SRT and WebVTT). They are drawn as plain white text at the bottom of the video.
**Show** puts them in the video's layer at the video's opacity (the default), or above the code at full opacity (`backgroundVideo.subtitleLayer`).
ASS styling is dropped, and so are positioned signs and drawings. Image subtitles (PGS, VobSub) aren't supported yet.
The player finds each line through the file's index (Cues) and fetches only the lines near the playhead. mkvmerge indexes every subtitle line; a file without such an index says so.

## Library (WebDAV)

The **Library** view browses WebDAV servers. Press **+** and enter the server URL, then a username and password if it needs them.
The password is kept in the editor's secret storage; `backgroundVideo.webdavSources` only holds the name, URL and username.
The view lists folders, video files (`.mkv`, `.mp4`, `.m4v`, `.mov`, `.webm`) and images. Clicking a video plays it, and clicking an image asks which area to add it to.
Listing runs in the extension host, so it needs no CORS. Playback runs in the browser, so it needs the same cross-origin access as any other URL (see below).

## Images

The **Images** section adds pictures to an area: the full window, the editor, the side bar, the secondary side bar or the panel.
Pick the area, then paste an image URL or click an image in the Library. Each area has its own list. With **Rotate** on, the area moves to the next image at the interval set by the slider (10 seconds to an hour).
The images, rotation and interval are saved in `backgroundVideo.images` and shared by every window. Opacity and fit are shared with the video.
A picture can sit under a part while the video plays in another area; with a full-window image, the video is drawn over it.
With See-through on, a part with no picture under it keeps its theme color.

The extension host downloads each image, so Library images use the saved password.
The file's bytes must be PNG, JPEG, GIF, WebP, AVIF or BMP (checked with [file-type](https://github.com/sindresorhus/file-type)), up to 50 MB.
SVG isn't accepted, because the page serves the file from the editor's own origin, where a script in an SVG could run with the editor's access.
The files go next to the player, in `out/vs/code/browser/workbench/background-video-images/`, and the page loads them from its own origin. A browser can't send the Library's password with an `<img>`, and an `http:` server would be blocked as mixed content on an `https:` editor.

A window learns about image changes from its pane. A window whose pane has never been opened since it loaded shows changes made elsewhere (another device or a hand edit) after a reload.

## See-through UI

With **See-through UI** on (the default), the video is drawn behind the editor and the theme's background colors are made transparent, so your theme doesn't tint the picture.
The rule works from the theme itself rather than from a list of widgets. VS Code paints every surface from `--vscode-*` color variables, so the player rewrites each background variable once.
The workbench parts (editor, side bar, panel, tabs) become fully transparent. Every other background, which covers popups, menus, dropdowns, dialogs, hovers and inputs, becomes the theme's color at 60% opacity.
A widget an extension or a VS Code update adds uses the same variables, so it follows the rule without changes. The rules are rebuilt when the theme changes.
Borders keep the panes apart, and syntax colors keep your theme's colors.
Opacity then works as the video's brightness. This only changes CSS in the page; your settings and theme are untouched.
It also clears the backgrounds of extension panes (webviews such as Pokechi), which code-server serves from the editor's own origin. VS Code Web serves webviews from another origin, so those keep their colors.
The minimap and the overview ruler beside the scroll bar paint the editor background into canvases, so an SVG filter keys that color out and keeps the code and the marks.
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
- The player uses [mediabunny](https://mediabunny.dev) to read the file with HTTP range requests.
  The video is decoded with WebCodecs and drawn to a canvas whenever the browser can decode it. In Safari's native window fullscreen, a playing `<video>` makes macOS pace the whole window to the film, so scrolling the editor stutters; a canvas doesn't.
  When WebCodecs can't decode the video, mediabunny remuxes it (H.264 or HEVC, no re-encoding) into fragmented MP4 for a muted `<video>` through Media Source Extensions. The page's CSP blocks `blob:` media URLs, so the MediaSource is attached with `srcObject`.
  Audio always plays through Web Audio, and the picture follows it by adjusting the video's playback rate a few percent.
  The clock only runs while decoded audio covers it: playback starts once half a second of sound is decoded, and pauses with **Buffering…** in the pane if the audio runs dry. Otherwise a film read more slowly than its bitrate (a Blu-ray remux on a slow link, say) keeps playing, but every audio buffer arrives after its time and is dropped, so it plays silent.
  Decoded audio is scheduled back to back rather than at each frame's container timestamp. Some MKVs pack several Opus frames into one block without a duration, and mediabunny then gives them all the block's timestamp; scheduled by timestamp they would overlap and leave gaps.
  Audio formats that WebCodecs can't decode use mediabunny's WebAssembly decoders, which load only when a file needs one.
- The pane is a webview, a frame inside the editor page. It sends controls to the player with `postMessage`, and the player answers at once with its time, duration and tracks.
  Library clicks and Command Palette commands go from the extension to the pane and then to the page the same way. Each window has its own pane, so they reach only that window.
- What a window plays (URL, pause state, subtitle track) lives in that page and its `sessionStorage`. A Library file's Basic auth header is kept there too, never in `localStorage` or on disk.
- Display settings are ordinary VS Code user settings. The page can't read them, so the pane sends them to it when the window loads and when they change.
  An open window doesn't hear about another window's settings change from VS Code, so each page also saves them to `localStorage`, and the browser passes the change to the other windows' pages.
  code-server doesn't reload a `settings.json` edited outside the editor, so a hand edit applies after a reload.
- The `<video>` path buffers 20 seconds ahead. It removes played video only up to a key frame whose group has fully played, because Media Source Extensions also removes every frame that depends on a removed one. A time-based cut in a film with 10-second groups would remove the group being shown. The canvas path reads up to 30 seconds (at most 96 MB) ahead over two parallel range requests and decodes a few frames ahead, into a canvas no larger than the screen.
  **Show playback stats** overlays the path in use, how far ahead it has buffered, dropped frames, and (for `<video>`) how far the picture is from the sound.
- FLAC and Opus with more than two channels (5.1, 7.1) are decoded in a Web Worker by [`@wasm-audio-decoders/flac`](https://github.com/eshaz/wasm-audio-decoders) and [`opus-decoder`](https://github.com/eshaz/wasm-audio-decoders), because WebCodecs in Safari decodes neither.
- **Background View: Remove Player from Editor** stops the video, removes the tag, the player folder and the downloaded images, and keeps them out until you open a video again.

### When nothing plays

With no video open, or with the video paused, the player sets no timers and requests no animation frames.
Its listeners and observers wake only when something changes, such as a message from the pane, a resize or a theme change.
- The page loads a small script (about 23 KB). The player engine and mediabunny load with the first video.
- Images are plain `<img>` layers. Rotation sets one timer per rotating area and stops while the tab is hidden; without rotation, images set no timers.
- The AudioContext is made with the first video and suspended whenever nothing plays, which releases the audio device. It is never closed, because Safari would need another click to start a new one.
- While paused, the decoders and the read-ahead wait for playback to change instead of checking on a timer.
- See-through reacts to events only: a theme change, or a webview frame loading.
- The pane greets the page when it loads and then waits for messages.
  VS Code's own frame around any webview view checks focus four times a second while the view is loaded. The pane keeps its webview loaded when hidden, so Library clicks and palette commands can reach the page without opening the side bar.

## Development

```sh
npm ci
npm test
npx @vscode/vsce package --no-dependencies   # runs npm run build (esbuild) through vscode:prepublish
```

Pushing a `v*` tag builds the VSIX and attaches it to a GitHub release.
