// Who sent a postMessage, for the panes (webviews) and the workbench page.

// Whether child is one of parent's frames. VS Code sets window.parent = window inside a webview,
// so a frame's real parent is found from the parent's side.
export function isChildFrame(parent, child) {
  try {
    for (let index = 0; index < parent.length; index += 1) if (parent[index] === child) return true;
  } catch {
    // parent isn't a window, or can't be read.
  }
  return false;
}

// Whether a message to the workbench page came from extensionId's own pane, e.g. 'nyc-design.background-video'.
// The workbench gives each webview host iframe a URL with ?extensionId=..., which no webview can change,
// so a message counts only if it comes from a frame inside one of that extension's host iframes.
export function isOwnPane(source, extensionId) {
  for (const iframe of document.querySelectorAll('iframe')) {
    let owner;
    try {
      owner = new URL(iframe.src, location.href).searchParams.get('extensionId');
    } catch {
      continue;
    }
    if (owner?.toLowerCase() !== extensionId) continue;
    const host = iframe.contentWindow;
    if (host && (host === source || isChildFrame(host, source))) return true;
  }
  return false;
}
