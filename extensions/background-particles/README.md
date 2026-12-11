# Background Particles

Draws moving particles behind the editor in code-server, VS Code Web and VS Code desktop, and they react to the mouse pointer. It's built on [tsParticles](https://github.com/tsparticles/tsparticles). It works on its own or alongside [Background Video](../background-video/README.md) and [Background Images](../background-images/README.md): the particles drift over their pictures.

## Use

Open **Background Particles** in the activity bar. The **Particles** pane has:

- **Show particles**, which turns them on or off. `Ctrl+Alt+Shift+P` does the same, as do **Show Particles** and **Hide Particles** in the Command Palette.
- **See-through UI**, which works like the other two extensions': on, the particles sit behind a transparent UI over the window's black (or the other extensions' pictures); off, they're drawn over the UI at their opacity. Either way they take no clicks or keys.
- **Effect**: Constellation (points joined by lines when close), Stars, Snow or Fireflies.
- **Mouse**: what the particles do near the pointer. Push away, Pull in, Draw lines, Grow, or Nothing.
- **Amount**, **Speed** and **Opacity**. Amount and speed multiply the effect's own; the count also grows with the window's size.
- **Color**, which replaces the effect's color. The reset button beside it goes back to the effect's.
- **Frame rate**: Display rate (the default) draws on every frame the browser draws, so a 120 Hz display gets 120 frames a second in Chrome. Safari draws pages at 60 fps unless its **Prefer Page Rendering Updates near 60fps** feature flag (Settings, Feature Flags) is off. 60 fps and 30 fps cost less. The particles move at the same speed at any rate.

Each control writes a `backgroundParticles.*` user setting, so the settings also live in the Settings editor and in `settings.json`, and a folder's workspace settings can override them.

After installing, open the **Background Particles** view once in each open window; in code-server the pane adds the page script to that window, with no reload. VS Code Web and VS Code desktop offer one reload instead. Windows opened later load the script with the page. See [Editors](../../README.md#editors).

## Cost

With the particles off, the page script only listens for a change: tsParticles isn't even loaded, and nothing runs on a timer.
With them on, tsParticles draws each frame on the page's main thread, and pauses with the browser's animation frames while the tab is hidden.
In headless Chromium on Linux (software drawing, 1600×1000, 60 Hz), the default Constellation added about 8% of the main thread's time to an idle editor, about 1.3 ms a frame. Twice the frames cost about twice that, so expect about 16% at 120 Hz with the same drawing speed; a Mac's GPU-backed canvas should draw faster, which hasn't been measured.

tsParticles skips a frame that arrives even slightly early for its frame cap, and browser frame times jitter, so a cap equal to the display's rate dropped frames at random: a 60 fps cap drew only 39 frames a second at 60 Hz, unevenly. The caps are therefore set 10% above their rate (66 for 60 fps, 33 for 30 fps), which drew a steady 59 and 30, and Display rate sets no cap.

tsParticles 4 can draw from a Worker through an OffscreenCanvas, but its mouse reactions don't work there yet. Its maintainers plan Worker support with interactivity for 5.0 ([tsparticles#6029](https://github.com/tsparticles/tsparticles/issues/6029)). When that ships, the page can hand the canvas to a Worker without changing the settings.

## How it works

- The extension copies its page script (about 15 KB, plus about 150 KB of tsParticles that loads only when the particles show) into `out/vs/code/browser/workbench/background-particles/` (`electron-browser` in VS Code desktop) and adds a `<script>` tag to `workbench.html`. See [Page scripts without a reload](../../README.md#page-scripts-without-a-reload).
- Each window's settings go to `background-particles-config/<window key>.json` next to `workbench.html`, or `default.json` for a window with no folder. The window key is the folder's path in base64url, which the page also knows. The page reads that file when it loads and when its tab or window comes back, and its own pane passes a change on at once.
- The particles draw in a full-window layer with `pointer-events: none`, which follows the pointer through the page's own `mousemove` events (`detectsOn: 'window'`). The pointer isn't followed over an extension's pane, whose frame keeps its own events.
- Showing, See-through and opacity only restyle the layer. Any other change reloads the particles with the new options.
- See-through UI clears the theme's backgrounds over the whole window, with the same rules as the other two extensions (`shared/page/see-through.js`), and sets a transparent `terminal.background` for the current theme.
- **Background Particles: Remove from Editor** removes the tag, the script and the settings files. Changing a setting adds them back.
