// Runs the real see-through code in Chromium on a webview built the way code-server nests one, to
// check what a webview's text looks like when its stylesheet uses a cleared surface as a text color.
import { expect, test } from '@playwright/test';
import { build } from 'esbuild';

// The webview's stylesheet, in the layers Tailwind writes: its own names for the theme's colors, and
// a tooltip that swaps them (the editor's foreground behind text in the editor's background).
const WEBVIEW_STYLES = `
  @layer theme { :root { --background: var(--vscode-editor-background, #111111); --foreground: var(--vscode-editor-foreground); } }
  @layer utilities {
    .bg-foreground { background-color: var(--foreground); }
    .bg-background { background-color: var(--background); }
    .text-background { color: var(--background); }
    .text-red { color: rgb(255, 0, 0); }
  }`;
const EDITOR_BACKGROUND = 'rgb(30, 30, 30)';
const CLEAR = 'rgba(0, 0, 0, 0)';

test('a webview keeps text that is colored with a cleared surface', async ({ page }) => {
  const bundle = await build({ entryPoints: ['shared/page/see-through.js'], bundle: true, format: 'iife', globalName: 'seeThroughModule', write: false });
  // Any page of the server gives the frames one origin, as in code-server.
  await page.goto('/healthz');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate((styles) => {
    const host = document.createElement('iframe');
    host.className = 'webview';
    document.body.append(host);
    const frame = host.contentDocument.createElement('iframe');
    host.contentDocument.body.append(frame);
    const content = frame.contentDocument;
    content.documentElement.setAttribute('style', '--vscode-editor-background: #1e1e1e; --vscode-editor-foreground: #cccccc; --vscode-editorWidget-background: rgba(17, 17, 17, 0.94);');
    content.head.innerHTML = `<style>${styles}</style>`;
    content.body.innerHTML = '<div id="tooltip" class="bg-foreground text-background">Go to Code</div><div id="surface" class="bg-background">tree</div><div id="later" class="text-background text-red">later rule wins</div><span id="widget" style="color: var(--vscode-editorWidget-background)"></span>';
    window.seeThroughs = { video: window.seeThroughModule.createSeeThrough('video'), images: window.seeThroughModule.createSeeThrough('images') };
  }, WEBVIEW_STYLES);

  const shown = () => page.evaluate(() => {
    const content = document.querySelector('iframe.webview').contentDocument.querySelector('iframe').contentDocument;
    const style = (id) => content.defaultView.getComputedStyle(content.getElementById(id));
    return { tooltipText: style('tooltip').color, surface: style('surface').backgroundColor, later: style('later').color, widget: style('widget').color };
  });
  const set = (owner, on) => page.evaluate(([name, enabled]) => window.seeThroughs[name].set(enabled, new Set(['fullscreen'])), [owner, on]);
  const before = { tooltipText: EDITOR_BACKGROUND, surface: EDITOR_BACKGROUND, later: 'rgb(255, 0, 0)', widget: 'rgba(17, 17, 17, 0.94)' };
  // Mermaid's preview reads a theme color as a computed color and takes only rgb() or rgba(), so a
  // theme color that isn't opaque must stay rgba() at 60%, not become color-mix()'s color(srgb …).
  const seeThrough = { ...before, surface: CLEAR, widget: 'rgba(17, 17, 17, 0.565)' };

  expect(await shown()).toEqual(before);
  await set('video', true);
  expect(await shown()).toEqual(seeThrough);
  // The two extensions' instances cover the same webview, and either may turn off first.
  await set('images', true);
  await set('video', false);
  expect(await shown()).toEqual(seeThrough);
  await set('images', false);
  expect(await shown()).toEqual(before);
});

test('a webview in a floating window is covered like one in the main window', async ({ page }) => {
  const bundle = await build({ entryPoints: ['shared/page/see-through.js'], bundle: true, format: 'iife', globalName: 'seeThroughModule', write: false });
  await page.goto('/healthz');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(async () => {
    // A Markdown preview with a Mermaid subgraph, which Mermaid fills with the editor's background.
    const WEBVIEW = '<html style="--vscode-editor-background: #1e1e1e"><body><div id="subgraph" style="background-color: var(--vscode-editor-background)"></div></body></html>';
    // Adds a webview to the floating window and waits for the host frame to load, as a preview opened there does.
    window.addWebview = async (name) => {
      const host = window.floating.document.createElement('iframe');
      host.className = 'webview';
      host.id = name;
      host.srcdoc = `<iframe srcdoc='${WEBVIEW}'></iframe>`;
      const loaded = new Promise((resolve) => host.addEventListener('load', resolve, { once: true }));
      window.floating.document.body.append(host);
      await loaded;
    };
    window.floating = window.open('/healthz', '_blank', 'popup=yes,width=400,height=300');
    await new Promise((resolve) => window.floating.addEventListener('load', resolve, { once: true }));
    await window.addWebview('moved');
    window.seeThrough = window.seeThroughModule.createSeeThrough('images');
  });
  const subgraph = (name) => page.evaluate((id) => {
    const content = window.floating.document.getElementById(id).contentDocument.querySelector('iframe').contentDocument;
    return content.defaultView.getComputedStyle(content.getElementById('subgraph')).backgroundColor;
  }, name);
  const set = (on) => page.evaluate((enabled) => window.seeThrough.set(enabled, new Set(['fullscreen'])), on);

  // The window opens while see-through is on, holding the editor that was moved into it.
  await set(true);
  expect(await subgraph('moved')).toBe(EDITOR_BACKGROUND);
  await page.evaluate(() => { window.closeFloating = window.seeThrough.addWindow(window.floating); });
  expect(await subgraph('moved')).toBe(CLEAR);
  await page.evaluate(() => window.addWebview('opened'));
  expect(await subgraph('opened')).toBe(CLEAR);

  await set(false);
  expect([await subgraph('moved'), await subgraph('opened')]).toEqual([EDITOR_BACKGROUND, EDITOR_BACKGROUND]);
  // See-through turns on with the window already open.
  await set(true);
  expect([await subgraph('moved'), await subgraph('opened')]).toEqual([CLEAR, CLEAR]);
});

test.describe('with a dark preference', () => {
  test.use({ colorScheme: 'dark' });

  test('a webview whose root asks for a dark color-scheme shows the picture, not the browser\'s dark backdrop', async ({ page }) => {
    const bundle = await build({ entryPoints: ['shared/page/see-through.js'], bundle: true, format: 'iife', globalName: 'seeThroughModule', write: false });
    await page.goto('/healthz');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(async () => {
      document.body.style.margin = '0';
      // Stands for the picture under the workbench.
      const picture = document.createElement('div');
      picture.style.cssText = 'position: fixed; inset: 0; z-index: -1; background: rgb(255, 0, 0);';
      document.body.append(picture);
      const host = document.createElement('iframe');
      host.className = 'webview';
      host.style.cssText = 'border: 0; width: 200px; height: 200px;';
      document.body.append(host);
      host.contentDocument.body.style.margin = '0';
      const frame = host.contentDocument.createElement('iframe');
      frame.style.cssText = 'border: 0; width: 200px; height: 200px;';
      // As Code Feedback's notes view does. A loaded document, because the browser gives the empty
      // document a new frame starts with no backdrop.
      frame.srcdoc = '<html style="--vscode-sideBar-background: #252526"><head><style>:root { color-scheme: light dark; }</style></head><body>notes</body></html>';
      const loaded = new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
      host.contentDocument.body.append(frame);
      await loaded;
      window.seeThrough = window.seeThroughModule.createSeeThrough('video');
    });
    // Whether the webview shows the picture: its pixel matches the picture's beside it.
    const pixel = (x, y) => page.screenshot({ clip: { x, y, width: 1, height: 1 } });
    const showsThrough = async () => (await pixel(100, 100)).equals(await pixel(250, 250));

    expect(await showsThrough()).toBe(false);
    await page.evaluate(() => window.seeThrough.set(true, new Set(['fullscreen'])));
    expect(await showsThrough()).toBe(true);
  });
});
