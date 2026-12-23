# Background Images

Shows pictures or short looping videos behind the editor in code-server, VS Code Web and VS Code desktop: one for the whole window, or a different one behind the editor, the side bar, the secondary side bar or the panel. An area can also rotate through several.
Every window shows the same images by default, and a folder can have its own. It works on its own or alongside [Background Video](../background-video/README.md), whose video plays over a full-window image.

## Use

Open **Background Images** in the activity bar. The **Images** pane has:

- **Show images**, which turns images on or off in every window (also **Background Images: Show Images** and **Hide Images** in the Command Palette).
- **See-through UI**, which works like Background Video's: on, the pictures sit behind a transparent UI; off, they're drawn over the UI at the area's opacity.
- **Area**, which picks the area the controls below edit. Each area keeps its own images, **Opacity**, **Fit** (Cover fills and crops, Contain shows the whole image) and rotation. With See-through on, opacity works as brightness. Transparent parts of a PNG, GIF, WebP or AVIF stay transparent, so the full-window image (or the window's black) shows through them; the same goes for the bars Contain leaves.
- **Own images for this workspace**, which gives the opened folder (or `.code-workspace` file) its own list, opacity, fit and rotation for the area. The list starts as a copy of the default one. Other areas, and every other window, keep showing the default list. Turning it off shows the default list again and keeps the folder's list for next time. The reset button beside the checkbox replaces the folder's list and look with the default ones again, after asking. A window with no folder always shows the default list.
- The area's list. Click a row to show that image in the area. The highlighted row is the one this window shows, so it follows rotation, which goes on from the row you click. Hover a row to **save** a URL image or **remove** it from the area. In a folder's own list, the globe button also adds the image to the default list.
- A URL field, and **Upload** for files on your computer. You can also drop files on the pane.
- An area can hold a short video (MP4, M4V, MOV or WebM) instead of a picture. It loops, muted, as an animated background. A video the browser can't play is marked in the list; use an H.264 MP4 or a WebM. Safari plays HEVC, Chromium usually doesn't.
- **Rotate**, which moves to the area's next image at the interval set by the slider (10 seconds to an hour).

`Ctrl+Alt+Shift+S` turns See-through UI on or off.
`Ctrl+Alt+Shift+H` switches Show images. It's an editor keybinding, so it works while a picture covers the editor (the pictures don't take clicks or keys).
Background Video has its own settings and `Ctrl+Alt+S` and `Ctrl+Alt+H` for the video; the two extensions don't depend on each other.

After installing, open the **Background Images** view once in each open window; in code-server the pane adds the page script to that window, with no reload. VS Code Web and VS Code desktop offer one reload instead. Windows opened later load the script with the page. See [Editors](../../README.md#editors).

## Saved images

An upload is always saved. A URL image is fetched again by each editor until you save it; once saved, it shows even if the URL goes away.
Saved images are kept in the extension's global storage (`User/globalStorage/nyc-design.background-images/saved/`), which survives restarts. Every window of the editor shares that folder, and so do several machines or containers if they are set up to share the editor's global storage. Only images you upload or save go there.

The **Saved Images** view lists them, with the areas each one is shown in. Click one to open it. The buttons on its row show it in an area or delete it, and its menu also renames it.
Deleting a saved URL image returns its areas to the URL; deleting an upload removes it from its areas.
Renaming or deleting reaches the default lists and the open folder's own lists. Another folder's own list can't be reached from here, so it shows that image as missing until you remove the row.

## What is kept where

- `state.json`, next to `saved/`, holds Show images, See-through UI and each area's images, opacity, fit and rotation. This is the default state. Every window watches the file, and reads it again when the window gets the focus, because a folder shared between machines doesn't always report the other machine's writes.
- A folder's own images are in a second `state.json`, in the extension's storage for that folder (`User/workspaceStorage/<id>/nyc-design.background-images/`). It holds only the areas, each with whether the folder shows its own list there.
- The pictures the page shows are copied or downloaded into `out/vs/code/browser/workbench/background-images-cache/`, next to the page script, with a `layers.json` listing each area's default files and a `layers/<window key>.json` listing what one window shows. The window key is the folder's path in base64url, which the page also knows. A window's file that hasn't been written for 30 days is removed. The page loads the pictures from the editor's own origin, which its CSP allows; an `http:` server would be blocked as mixed content on an `https:` editor.
- Background Video 0.7.0 previews kept images in the `backgroundVideo.images` setting. They are imported once, into a new `state.json`.

## Safety

The extension host fetches each URL and checks the bytes with [file-type](https://github.com/sindresorhus/file-type), so the file must be a PNG, JPEG, GIF, WebP, AVIF or BMP image, or an MP4, M4V, MOV or WebM video, up to 50 MB, whatever the file name or Content-Type says.
SVG isn't accepted, because the editor serves the file from its own origin, where a script in an SVG opened as a page could run with the editor's access.
A URL with a user name or password is refused; upload that image instead.

## How it works

- A floating window ("Move Editor into New Window") shows the same full-window and editor images as its main window. See [Floating windows](../../README.md#floating-windows).
- The extension copies its page script (about 12 KB) into `out/vs/code/browser/workbench/background-images/` (`electron-browser` in VS Code desktop) and adds a `<script>` tag to `workbench.html`, which the page's `script-src 'self'` CSP allows. An editor update restores `workbench.html`, and the next activation adds the tag again. See [Page scripts without a reload](../../README.md#page-scripts-without-a-reload).
- Each area with images gets one `<img>` layer behind the UI. With See-through on, the picture is darkened with `filter: brightness()` rather than faded, so it keeps its transparent pixels and the layer under it shows through them. A video's canvas is faded over black instead: a video has no transparent pixels, and a filter on a canvas that changes every frame would cost work each frame. A full-window image sits under the part images, and Background Video's video sits above both.
- A video plays in a muted, looping `<video>` that isn't in the page, and each new frame is drawn to a canvas in the layer (`requestVideoFrameCallback`). Background Video draws to a canvas for the same reason: in Safari's native fullscreen, a playing `<video>` on screen paces the whole window to the film. The video pauses while the tab is hidden.
- Safari plays a video only from a server that answers range requests, and the editor's `/stable-<commit>/static/` route doesn't. code-server also serves its own files from `/_static/`, which does, so the page loads videos from there. In VS Code Web the video keeps the first URL, which Chromium plays and Safari doesn't.
- The theme's backgrounds are made see-through where a picture is, with the same rules as Background Video's See-through UI (`shared/page/see-through.js`). Parts with no picture keep their theme color. The terminal draws its background into a canvas when GPU acceleration is on, which CSS can't clear, so both extensions set a transparent `terminal.background` for the current theme in `workbench.colorCustomizations`. A value you set yourself is kept. **Remove from Editor** takes it out again, unless Background Video still uses it. Colors your settings give the title bar, status bar or activity bar (as Themetree and Peacock do per branch or per window), and custom borders and current-line colors, are kept: each window's extension host writes which colors `workbench.colorCustomizations` sets to a file next to `workbench.html` (`shared/host/custom-colors.js`), and the page leaves those alone.
- A window hears of a change three ways: its own pane passes the new layers on at once, a page that hears of one tells the browser's other windows through `localStorage`, and a page reads its layers file again when its tab or window comes back (at most every 2 seconds), and once more 1.5 seconds later. That last one covers a change made in another browser or on another machine: the extension host reads the state again at the same moment, and may write the file just after the page's first read.
- With no rotating area, the page sets no timers. A rotating area has one timer, which stops while the tab is hidden.
- **Background Images: Remove from Editor** removes the tag, the script and the cached pictures. Changing the images adds them back.
