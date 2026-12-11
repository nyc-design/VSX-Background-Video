# Background Video

Plays a video behind your code in code-server, VS Code Web and VS Code desktop, so you can watch a show while you work.
For still pictures behind the editor, see [Background Images](../background-images/README.md), which works alongside it.

MKV, MP4 and WebM files play wherever the browser's WebCodecs can decode the video (H.264, HEVC, VP9 or AV1, depending on the browser and device), including MKV in Safari, which a `<video>` element can't play.
Audio can be AAC, Opus, FLAC, AC-3, E-AC-3, DTS or TrueHD. MPEG-2 and VC-1 video don't play, because browsers have no decoder for them.

## Use

Open the **Background Video** view in the activity bar, paste the file's URL in the **Player** pane and press the play icon (or Enter).
For Basic auth, use `https://user:password@host/path`, or add the server to the **Library**.
Opening the Player pane adds the player to the window, with no reload in code-server. VS Code Web and VS Code desktop offer one reload the first time (see [Editors](../../README.md#editors)).
Click or type anywhere in the editor once to start the sound, because browsers only allow audio after a user gesture in the page.

The Player pane uses VS Code's own controls ([vscode-elements](https://vscode-elements.github.io)) and codicons, so it follows your theme.
It has play/pause, skip, a seek bar, and collapsible **Display** (opacity, See-through UI, fit, area, playback stats), **Audio** (volume, track) and **Subtitles** sections.
Display and volume changes apply immediately and are saved as `backgroundVideo.*` settings, which every window shares.
If the sound is heard late, as through Bluetooth headphones, set `backgroundVideo.audioDelay` to the lag in milliseconds (often 150 to 250) and the picture is held back to match.

Each browser window plays its own video. Opening, pausing or seeking in one window doesn't affect another, even on another device.
A reload resumes the window's video, and the position is saved per file in the browser.
A duplicated tab starts with nothing playing.

| Shortcut | Action |
|---|---|
| `Ctrl+Alt+P` | Play/pause |
| `Ctrl+Alt+.` | Forward 30 seconds |
| `Ctrl+Alt+,` | Back 10 seconds |
| `Ctrl+Alt+H` | Show or hide the video |
| `Ctrl+Alt+S` | Turn See-through UI on or off |

The page handles the first three itself, so they only reach the window you're typing in. They are physical keys (on a Mac, `Alt` is Option), and `backgroundVideo.shortcuts` changes them. `Ctrl+Alt+H` and `Ctrl+Alt+S` are editor keybindings instead, because they change settings; change them in Keyboard Shortcuts.
`Ctrl+Alt+H` switches **Show video** (`backgroundVideo.show`, in the Player pane's **Display** section). A hidden video keeps playing its sound. It's for when the picture hides the editor, say at full opacity with See-through off; the pictures don't take clicks or keys, so the shortcut still reaches the editor. The opacity slider is in the same section.
Background Images has its own switches and shortcuts (`Ctrl+Alt+Shift+H` and `Ctrl+Alt+Shift+S`).
The status bar button also plays and pauses. Every action is in the Command Palette under "Background Video".

## Subtitles

The **Subtitles** list shows the MKV's text subtitle tracks (ASS/SSA, SRT and WebVTT). They are drawn as plain white text at the bottom of the video.
**Show** puts them in the video's layer at the video's opacity (the default), or above the code at full opacity (`backgroundVideo.subtitleLayer`).
ASS styling is dropped, and so are positioned signs and drawings. Image subtitles (PGS, VobSub) aren't supported yet.
The player finds each line through the file's index (Cues) and fetches only the lines near the playhead. mkvmerge indexes every subtitle line; a file without such an index says so.

## Library (WebDAV)

The **Library** view browses WebDAV servers. Press **+** and enter the server URL, then a username and password if it needs them.
The sources and their passwords are kept in `library.json` in the extension's global storage, readable only by you. Every window of the editor shares that folder, so the Library is the same in each. Sources from earlier versions, which were kept in `backgroundVideo.webdavSources` with their passwords in the editor's secret storage, move there when the extension starts.
The view lists folders, video files (`.mkv`, `.mp4`, `.m4v`, `.mov`, `.webm`). Clicking a video plays it.
Listing runs in the extension host, so it needs no CORS. Playback runs in the browser, so it needs the same cross-origin access as any other URL (see below).

## See-through UI

With **See-through UI** on (the default), the video is drawn behind the editor and the theme's background colors are made transparent, so your theme doesn't tint the picture.
The rule works from the theme itself rather than from a list of widgets. VS Code paints every surface from `--vscode-*` color variables, so the player rewrites each background variable once.
The workbench parts (editor, side bar, panel, tabs) become fully transparent. Every other background, which covers popups, menus, dropdowns, dialogs, hovers and inputs, becomes the theme's color at 60% opacity.
A widget an extension or a VS Code update adds uses the same variables, so it follows the rule without changes. The rules are rebuilt when the theme changes.
Borders keep the panes apart, and syntax colors keep your theme's colors.
Opacity then works as the video's brightness. Apart from the terminal color below, this only changes CSS in the page; your theme is untouched.
It also clears the backgrounds of extension panes (webviews such as Pokechi), which code-server serves from the editor's own origin. VS Code Web serves webviews from another origin, so those keep their colors. A pane that asks for a dark color scheme (for example `color-scheme: light dark` on a Mac in dark mode) would otherwise get an opaque dark backdrop from the browser, so See-through sets that pane back to the default scheme while it is on.
The tab strips of the editor, the side bars and the panel keep the theme's strip color, half clear, and the selected tab is drawn in its part's own color on top, so it still stands out.
A pane may use a cleared color for text: V-NOC's tooltip is light, with text in the editor's background color. Such text keeps the theme's own color, so it stays readable.
The minimap and the overview ruler beside the scroll bar paint their background color into canvases, so an SVG filter keys that color out and keeps the code and the marks.
The terminal (with GPU acceleration) also paints into a canvas, but Safari skips SVG filters on WebGL canvases and stalls the page trying. So the extension sets a transparent `terminal.background` for the current theme in `workbench.colorCustomizations` instead, while See-through UI is on. A value you set yourself is kept. Turning See-through UI off, or **Remove from Editor**, takes it out again, unless Background Images still uses it. Colors your settings give the title bar, status bar or activity bar (as Themetree and Peacock do per branch or per window), and custom borders and current-line colors, are kept: each window's extension host writes which colors `workbench.colorCustomizations` sets to a file next to `workbench.html` (`shared/host/custom-colors.js`), and the page leaves those alone.
With Background Images installed too, each extension keeps its own see-through stylesheet, which only clears the parts its own pictures cover. So a part stays clear while either covers it, and neither extension needs the other.
With it off, the video is drawn over the UI at the chosen opacity, which works with any theme.

## Cross-origin sources

The page reads the file with `fetch`. Unless the file comes from the editor's own origin, the server must send CORS headers allowing it.
Most media servers don't. In Safari, turn on **Settings › Developer › Disable cross-origin restrictions** while watching, and turn it off afterwards.
The Developer tab appears after **Settings › Advanced › Show features for web developers** is on.
The editor's CSP only allows `https:` URLs from other origins. That holds in VS Code desktop too, where every source is another origin and needs CORS headers.

## How it works

- The extension copies a bundled player into the editor's `out/vs/code/browser/workbench/background-video/` folder.
  It also adds a `<script>` tag to `workbench.html`, which the page's `script-src 'self'` CSP allows.
  An editor update restores `workbench.html`, and the next activation adds the tag again. In VS Code desktop the folder is `electron-browser`, and the extension also names its Trusted Types policy there, which the desktop page needs before it starts the worker (see [Editors](../../README.md#editors)). A window that is already open gets the player from the Player pane. See [Page scripts without a reload](../../README.md#page-scripts-without-a-reload).
- Everything except the sound runs in one Web Worker per window (`engine-worker.js`), so a busy editor can't hold up the picture.
  The worker reads the file with HTTP range requests through [mediabunny](https://mediabunny.dev), decodes it with WebCodecs, and draws each frame to an `OffscreenCanvas` on the worker's own animation frames.
  In Safari 27 and Chrome 158 on a Mac, the worker drew every frame on time while the page's main thread was blocked for 2 seconds.
  A `<video>` element isn't used. It was dropped on the theory that a playing `<video>` in Safari's native window fullscreen makes macOS pace the whole window to the film; that was never proven, since the scroll lag also showed with a canvas.
  Other engines were tried in 0.9 and removed in 0.10: in Safari fullscreen, [libmedia](https://github.com/zhaohappy/libmedia) lagged the editor and stalled after skips, and [Wasm-Player](https://github.com/BigDonke/Wasm-Player) lagged it slightly.
- The worker also decodes the audio and sends it to the page about 4 seconds ahead, where it is scheduled on the page's AudioContext. Scheduled sound plays on the audio thread, so a busy page doesn't interrupt it either.
  Sound is the clock. The page posts which media time is heard at which moment, and the worker draws the frame due at each animation frame. A film without sound follows wall time instead.
  The clock starts once the picture for that position is decoded (it waits 3 seconds at most), so the picture doesn't begin late and drop frames to catch up after a seek.
  The clock only runs while decoded audio covers it: playback starts once half a second of sound is decoded, and pauses with **Buffering…** in the pane if the audio runs dry. Otherwise a film read more slowly than its bitrate (a Blu-ray remux on a slow link, say) keeps playing, but every audio buffer arrives after its time and is dropped, so it plays silent.
  Decoded audio is scheduled back to back rather than at each frame's container timestamp. Some MKVs pack several Opus frames into one block without a duration, and mediabunny then gives them all the block's timestamp; scheduled by timestamp they would overlap and leave gaps.
  Audio formats that WebCodecs can't decode use mediabunny's WebAssembly decoders, which load only when a file needs one.
  7.1 sound is folded to 5.1 before it reaches Web Audio, which mixes 5.1 down to your speakers by position but would play only the first channels of 7.1 and lose the dialogue.
- A source the browser can't reach at all fails at once with the error, instead of retrying without end.
  Once a source has answered, a dropped connection is retried by mediabunny, and a failed read (an expired link, say) restarts the picture up to three times before the film closes. Sound restarts the same way.
- The pane is a webview, a frame inside the editor page. It sends controls to the player with `postMessage`, and the player answers at once with its time, duration and tracks.
  Library clicks and Command Palette commands go from the extension to the pane and then to the page the same way. Each window has its own pane, so they reach only that window.
- What a window plays (URL, pause state, subtitle track) lives in that page and its `sessionStorage`. A Library file's Basic auth header is kept there too, never in `localStorage` or on disk.
- Display settings are ordinary VS Code user settings. The page can't read them, so the pane sends them to it when the window loads and when they change.
  An open window doesn't hear about another window's settings change from VS Code, so each page also saves them to `localStorage`, and the browser passes the change to the other windows' pages.
  code-server doesn't reload a `settings.json` edited outside the editor, so a hand edit applies after a reload.
- The worker reads up to 30 seconds (at most 128 MB) ahead over two parallel range requests and decodes a few frames ahead, into a canvas no larger than the screen. Resizing the area while playing keeps both.
  **Show playback stats** overlays how far ahead it has read and decoded, frames drawn and dropped, the longest gap between frames, and the audio queued.
- FLAC and Opus with more than two channels (5.1, 7.1) are decoded in a Web Worker by [`@wasm-audio-decoders/flac`](https://github.com/eshaz/wasm-audio-decoders) and [`opus-decoder`](https://github.com/eshaz/wasm-audio-decoders), because WebCodecs in Safari decodes neither.
- **Background Video: Remove Player from Editor** stops the video, removes the tag and the player folder, and keeps them out until you open a video again.

### When nothing plays

With no video open, or with the video paused, the player sets no timers and requests no animation frames.
Its listeners and observers wake only when something changes, such as a message from the pane, a resize or a theme change.
- The page loads a small script (about 20 KB). The engine worker and mediabunny load with the first video.
- The AudioContext is made with the first video and suspended whenever nothing plays, which releases the audio device. It is never closed, because Safari would need another click to start a new one.
- While paused, the decoders and the read-ahead wait for playback to change instead of checking on a timer.
- See-through reacts to events only: a theme change, or a webview frame loading.
- The pane greets the page when it loads and then waits for messages.
  VS Code's own frame around any webview view checks focus four times a second while the view is loaded. The pane keeps its webview loaded when hidden, so Library clicks and palette commands can reach the page without opening the side bar.

## Development

This extension lives in [VSX-Background-Video](../../README.md) with Background Images; see the root README to build and release it.
