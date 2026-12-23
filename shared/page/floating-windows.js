// Finds the editor's floating windows ("Move Editor into New Window"), so a page script can draw in them too.
// The workbench opens one with window.open as a blank page of this page's origin, copies this page's
// stylesheets into it (See-through UI's among them) and allows no scripts there. So the script in this
// page draws the floating window's layers, and the only way to learn of the window is to see it open.
// open still does exactly what it did: the call, its arguments and its result pass through untouched.

// The workbench's container in a floating window, which tells it apart from any other popup.
export const FLOATING_WORKBENCH = 'body > .monaco-workbench';
// A popup with no workbench after this long is some other window, and is left alone.
const WORKBENCH_WAIT_MS = 30000;

// Watches page (this window) for floating windows. Returns { onOpen }, where onOpen(mount) calls
// mount(floatingWindow) for each one, including those already open, once its workbench is there.
// mount returns a function that removes what it added, which is called when the floating window closes.
export function watchFloatingWindows(page = window) {
  // Each open floating window with what removes its layers, or null before onOpen was called.
  const opened = new Map();
  let mount = null;

  function close(floating) {
    const remove = opened.get(floating);
    opened.delete(floating);
    remove?.();
  }
  function add(floating) {
    opened.set(floating, mount?.(floating) ?? null);
    floating.addEventListener('pagehide', () => close(floating), { once: true });
  }

  // Waits for the workbench in a popup's blank document. A popup that loads an address gets a new
  // document, which this never sees, and a popup of another origin can't be read at all.
  function track(popup) {
    const popupDocument = popup.document;
    if (popup.location.href !== 'about:blank') return;
    const ready = () => popup.document === popupDocument && popupDocument.querySelector(FLOATING_WORKBENCH);
    if (ready()) return add(popup);
    const observer = new popup.MutationObserver(() => {
      if (!ready()) return;
      stop();
      add(popup);
    });
    const timer = page.setTimeout(() => observer.disconnect(), WORKBENCH_WAIT_MS);
    const stop = () => {
      observer.disconnect();
      page.clearTimeout(timer);
    };
    // The workbench adds a plain <div> and then gives it its classes, so class changes are watched too.
    observer.observe(popupDocument.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  }

  const open = page.open;
  page.open = function (...parameters) {
    const popup = Reflect.apply(open, this, parameters);
    try {
      if (popup) track(popup);
    } catch {
      // A popup this page can't read isn't a floating window.
    }
    return popup;
  };
  // A window that closed without telling (no pagehide) is noticed when this one gets the focus back.
  page.addEventListener('focus', () => {
    for (const floating of [...opened.keys()]) if (floating.closed) close(floating);
  });

  return {
    onOpen(nextMount) {
      mount = nextMount;
      for (const floating of [...opened.keys()]) opened.set(floating, mount(floating) ?? null);
    },
  };
}
