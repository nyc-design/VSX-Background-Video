// Adds an extension's page script to the workbench page that holds this pane, so it runs without a
// reload. In code-server the pane's frame has the page's origin, so the pane can reach the page's document.

export const WORKBENCH_FOLDER = '/out/vs/code/browser/workbench/';

// path is relative to workbench.html's folder, e.g. 'background-video/player.js?v=3f9c…'. Returns:
// - 'added' when this call added the script;
// - 'loaded' when the page already runs this build, from workbench.html or an earlier pane;
// - 'outdated' when the page runs another build, e.g. the one before an extension update. A second
//   copy would run a second player beside the first, so nothing is added;
// - 'unreachable' when the page can't be reached, e.g. in VS Code Web, whose webviews are cross-origin.
export function addPageScript(path, top = window.top) {
  try {
    const page = top.document;
    const scripts = [...page.scripts].map((script) => new URL(script.src || 'about:blank'));
    const folder = `${WORKBENCH_FOLDER}${path.split('/')[0]}/`;
    const running = scripts.find((url) => url.pathname.includes(folder));
    if (running) return running.search === new URL(path, running).search ? 'loaded' : 'outdated';
    const workbench = scripts.find((url) => url.pathname.endsWith(`${WORKBENCH_FOLDER}workbench.js`));
    if (!workbench) return 'unreachable';
    const script = page.createElement('script');
    script.type = 'module';
    script.src = new URL(path, workbench).href;
    page.head.append(script);
    return 'added';
  } catch {
    return 'unreachable';
  }
}

// What the pane tells its extension about addPageScript's result.
export const pageScriptReport = (status) => ({ type: 'pageScript', added: status !== 'unreachable' });

// What the pane shows while the page runs the build before an update. The older script keeps working
// with the pane and can't be swapped while it runs, so this only tells the user; nothing asks for a reload.
export const outdatedNote = (name) => `${name} was updated. This window uses the new version after its next reload.`;
