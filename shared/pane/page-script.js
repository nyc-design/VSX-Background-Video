// Adds an extension's page script to the workbench page that holds this pane, so it runs without a
// reload. In code-server the pane's frame has the page's origin, so the pane can reach the page's document.

const WORKBENCH_FOLDER = '/out/vs/code/browser/workbench/';

// path is relative to workbench.html's folder, e.g. 'background-video/player.js?v=3f9c…'.
// Returns false when the page can't be reached, e.g. in VS Code Web, whose webviews are cross-origin.
export function addPageScript(path, top = window.top) {
  try {
    const page = top.document;
    const scripts = [...page.scripts];
    // workbench.html already loaded the script, or a pane added it earlier. A second copy would run a
    // second player beside the first.
    const folder = `${WORKBENCH_FOLDER}${path.split('/')[0]}/`;
    if (scripts.some((script) => new URL(script.src || 'about:blank').pathname.includes(folder))) return true;
    const workbench = scripts.find((script) => new URL(script.src || 'about:blank').pathname.endsWith(`${WORKBENCH_FOLDER}workbench.js`));
    if (!workbench) return false;
    const script = page.createElement('script');
    script.type = 'module';
    script.src = new URL(path, workbench.src).href;
    page.head.append(script);
    return true;
  } catch {
    return false;
  }
}
