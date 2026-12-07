// Shortcuts are handled in the page rather than as VS Code keybindings, so they reach the page even
// when a picture covers the UI, and a player shortcut reaches only this window. They match event.code,
// the physical key: on a Mac, Ctrl+Alt+P types "π".
const KEY_CODES = { '.': 'Period', ',': 'Comma', '/': 'Slash', ';': 'Semicolon', "'": 'Quote', '[': 'BracketLeft', ']': 'BracketRight', '-': 'Minus', '=': 'Equal', '`': 'Backquote', space: 'Space', left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown' };

// "Ctrl+Alt+P" → { code: 'keyp', ctrl: true, alt: true, shift: false, meta: false }; an empty shortcut → null.
export function parseShortcut(text) {
  const parts = String(text ?? '').toLowerCase().split('+').map((part) => part.trim()).filter(Boolean);
  const key = parts.pop();
  if (!key) return null;
  const code = /^[a-z]$/.test(key) ? `Key${key}` : /^[0-9]$/.test(key) ? `Digit${key}` : KEY_CODES[key] ?? key;
  return {
    code: code.toLowerCase(),
    ctrl: parts.includes('ctrl'),
    alt: parts.includes('alt') || parts.includes('option'),
    shift: parts.includes('shift'),
    meta: parts.includes('cmd') || parts.includes('meta'),
  };
}

export const matchesShortcut = (event, shortcut) => event.code.toLowerCase() === shortcut.code
  && event.ctrlKey === shortcut.ctrl
  && event.altKey === shortcut.alt
  && event.shiftKey === shortcut.shift
  && event.metaKey === shortcut.meta;
