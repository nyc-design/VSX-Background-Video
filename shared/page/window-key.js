// The window's key, which names the files the extension host writes for this window alone next to
// workbench.html (shared/host/custom-colors.js): base64url of the folder's or .code-workspace file's
// path, e.g. '/workspaces/app' → 'L3dvcmtzcGFjZXMvYXBw'. null for a window with no folder.

// A path's key. One trailing slash is dropped, as the host drops it.
export function pathKey(path) {
  const trimmed = path.length > 1 ? path.replace(/\/+$/, '') : path;
  const bytes = new TextEncoder().encode(trimmed);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// In a browser the page's address names the folder: ?folder= or ?workspace=.
export function windowKey(search = location.search) {
  const parameters = new URLSearchParams(search);
  let value = parameters.get('folder') ?? parameters.get('workspace');
  if (!value) return null;
  // The parameter is a path, or a URI such as vscode-remote://host/workspaces/app.
  if (/^[a-z][\w+.-]*:\/\//i.test(value)) {
    try {
      value = decodeURIComponent(new URL(value).pathname);
    } catch {
      return null;
    }
  }
  return pathKey(value);
}

// The desktop app's page has no such address. Its preload script gives the page the window's
// configuration instead, whose workspace is { uri } for a folder and { configPath } for a .code-workspace file.
async function desktopWindowKey() {
  try {
    const configuration = await globalThis.vscode?.context?.resolveConfiguration?.();
    const path = (configuration?.workspace?.configPath ?? configuration?.workspace?.uri)?.path;
    return typeof path === 'string' && path ? pathKey(path) : null;
  } catch {
    return null;
  }
}

// The key in either editor. It doesn't change while the page lives, so it is found once.
let resolved;
export function resolveWindowKey() {
  resolved ??= Promise.resolve(windowKey() ?? desktopWindowKey());
  return resolved;
}
