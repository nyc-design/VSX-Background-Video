# Background Particles

Draws moving particles behind the editor in code-server, VS Code Web and VS Code desktop, and they react to the mouse pointer. They are drawn in a worker, so a busy editor doesn't stall them. It works on its own or alongside [Background Video](../background-video/README.md) and [Background Images](../background-images/README.md): the particles drift over their pictures.

## Use

Open **Background Particles** in the activity bar. The **Particles** pane has:

- **Show particles**, which turns them on or off. `Ctrl+Alt+Shift+P` does the same, as do **Show Particles** and **Hide Particles** in the Command Palette.
- **See-through UI**, which works like the other two extensions': on, the particles sit behind a transparent UI over the window's black (or the other extensions' pictures); off, they're drawn over the UI at their opacity. Either way they take no clicks or keys.
- **Own particles for this workspace**, which gives the opened folder (or `.code-workspace` file) its own effect, mouse reaction, amount, speed, opacity, color and frame rate. They start as a copy of the default ones, and every other window keeps the defaults. Turning it off shows the defaults again and keeps the folder's own for next time. The reset button beside it replaces them with the defaults again, after asking. Show and See-through UI stay the same in every window, as in Background Images. A window with no folder always uses the defaults.
- **Effect**: Constellation (points joined by lines when close), Stars, Snow or Fireflies.
- **Mouse**: what the particles do near the pointer. Push away, Pull in, Draw lines, Grow, or Nothing.
- **Amount**, **Speed** and **Opacity**. Amount and speed multiply the effect's own; the count also grows with the window's size.
- **Color**, which replaces the effect's color. The reset button beside it goes back to the effect's.
- **Frame rate**: Display rate (the default) draws on every frame the browser draws, so a 120 Hz display gets 120 frames a second in Chrome. Safari draws pages at 60 fps unless its **Prefer Page Rendering Updates near 60fps** feature flag (Settings, Feature Flags) is off. 60 fps and 30 fps cost less. The particles move at the same speed at any rate.

The default settings are the `backgroundParticles.*` user settings, so they also live in the Settings editor and in `settings.json`. A workspace's own are kept in the editor's storage for that folder (`User/workspaceStorage/<id>/state.vscdb`), so nothing is written into the folder.

After installing, open the **Background Particles** view once in each open window; in code-server the pane adds the page script to that window, with no reload. VS Code Web and VS Code desktop offer one reload instead. Windows opened later load the script with the page. See [Editors](../../README.md#editors).

## Cost

With the particles off, the page script only listens for a change of settings: there is no worker, and nothing runs on a timer.

With them on, a worker moves and draws the particles on its own animation frames, so the page's main thread, which runs the editor, only passes on the pointer, the window's size and the settings. In headless Chromium on Linux at 1600×1000 with the default Constellation, the page's main thread spent about 0.3% more time busy than with the particles off. The worker's JavaScript took about 0.1 ms a frame, or 0.3 ms at amount 3. Through a 3-second block of the page's main thread, the worker kept drawing 60 frames a second with no gap over 17 ms, while the page drew none.

Nothing pauses the particles on purpose. The browser stops a hidden page's animation frames, and the worker's with them, and starts them again by itself when the page shows, without waiting for the editor. The first frame after such a gap moves the particles only two frames' worth, so they carry on from where they were instead of jumping. Under a frame rate cap, a frame that comes up to 10% early still counts, because frame times jitter: a stricter cap would drop frames at random and stutter. So 60 fps on a 120 Hz display draws every second frame.

[tsParticles](https://github.com/tsparticles/tsparticles) 4 was tried first. It draws on the page's main thread whenever the particles react to the pointer, so the particles stalled whenever the editor was busy. Its worker mode with interactivity is planned for 5.0 ([tsparticles#6029](https://github.com/tsparticles/tsparticles/issues/6029)).

## How it works

- A floating window ("Move Editor into New Window") gets its own canvas and worker with the main window's settings. See [Floating windows](../../README.md#floating-windows).
- The extension copies its page script (about 20 KB in all) into `out/vs/code/browser/workbench/background-particles/` (`electron-browser` in VS Code desktop) and adds a `<script>` tag to `workbench.html`. See [Page scripts without a reload](../../README.md#page-scripts-without-a-reload).
- Each window's settings go to `background-particles-config/<window key>.json` next to `workbench.html`, or `default.json` for a window with no folder. The window key is the folder's path in base64url, which the page also knows. The page reads that file when it loads and when its tab or window comes back, and its own pane passes a change on at once.
- The particles draw in a full-window canvas with `pointer-events: none`. The page hands the canvas to `particles-worker.js` once (`transferControlToOffscreen`), and passes on its own `pointermove` events. The pointer isn't followed over an extension's pane, whose frame keeps its own events.
- `simulation.js` moves and draws the particles, and the tests run it as it is. It draws all lines and dots of one opacity as one path, and joins the Constellation's particles through a grid, so a frame's cost grows with the number of particles rather than its square.
- Showing, See-through and opacity only restyle the canvas. A new effect starts new particles; the other settings change the particles already moving.
- VS Code desktop's page only starts a worker through a Trusted Types policy, so the extension lists `backgroundParticles` in `workbench.html`'s policies, as Background Video does with its own.
- See-through UI clears the theme's backgrounds over the whole window, with the same rules as the other two extensions (`shared/page/see-through.js`), and sets a transparent `terminal.background` for the current theme.
- **Background Particles: Remove from Editor** removes the tag, the script and the settings files. Changing a setting adds them back.
