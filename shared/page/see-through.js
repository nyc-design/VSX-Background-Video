// See-through UI: VS Code publishes every theme color as a --vscode-* CSS variable, and its parts,
// widgets and extension views paint their backgrounds with them. Each background variable is rewritten
// from the theme's own value: the shell's surfaces below are cleared, and everything drawn over them
// (menus, quick open, dropdowns, hovers, inputs, highlights) keeps its color at OVERLAY_PERCENT, so the
// picture (a video or an image) shows through. A widget or extension color VS Code adds later is covered without being listed.
//
// Nothing here runs while see-through is off. While it is on, the page reacts only to events:
// a theme change, and a webview frame loading.
const SURFACES = [
  'editor.background',
  'editorGutter.background',
  'editorPane.background',
  'minimap.background',
  'editorGroupHeader.tabsBackground',
  'editorGroupHeader.noTabsBackground',
  'tab.inactiveBackground',
  'tab.unfocusedInactiveBackground',
  'breadcrumb.background',
  'sideBar.background',
  'sideBarSectionHeader.background',
  'sideBarTitle.background',
  'activityBar.background',
  'panel.background',
  'terminal.background',
  'statusBar.background',
  'statusBar.noFolderBackground',
  'titleBar.activeBackground',
  'titleBar.inactiveBackground',
  'welcomePage.background',
];
const OVERLAY_PERCENT = 60;
// Colors chosen for the see-through look rather than derived: a light wash for the active tab, and
// light borders that keep the panes apart over a dark picture.
const FIXED_COLORS = {
  'tab.activeBackground': '#ffffff14',
  'tab.unfocusedActiveBackground': '#ffffff0a',
  'editorGroup.border': '#ffffff26',
  'sideBar.border': '#ffffff26',
  'panel.border': '#ffffff26',
  'activityBar.border': '#ffffff26',
  'statusBar.border': '#ffffff26',
  'titleBar.border': '#ffffff26',
  'tab.border': '#ffffff1a',
};
const variableOf = (key) => `--vscode-${key.replace(/\./g, '-')}`;
const SURFACE_VARIABLES = new Set(SURFACES.map(variableOf));
const FIXED_VARIABLES = Object.fromEntries(Object.entries(FIXED_COLORS).map(([key, value]) => [variableOf(key), value]));

// The overriding declarations for a theme's variables, given as [name, value] pairs.
export function seeThroughDeclarations(variables) {
  const declarations = ['--modern-ui-shell-background: transparent !important;'];
  for (const name of SURFACE_VARIABLES) declarations.push(`${name}: transparent !important;`);
  for (const [name, value] of variables) {
    if (!/background/i.test(name) || SURFACE_VARIABLES.has(name) || name in FIXED_VARIABLES) continue;
    declarations.push(`${name}: color-mix(in srgb, ${value} ${OVERLAY_PERCENT}%, transparent) !important;`);
  }
  for (const [name, value] of Object.entries(FIXED_VARIABLES)) declarations.push(`${name}: ${value} !important;`);
  return declarations.join('');
}

// A few containers are painted by VS Code with the theme's color itself, not its variable, so they are
// cleared directly. All of them are parts of the shell layout.
const FIXED_BACKGROUNDS = [
  '.monaco-workbench',
  '.monaco-workbench .monaco-grid-view',
  '.monaco-workbench .part',
  '.monaco-workbench .part > .content',
  '.monaco-workbench .split-view-view',
  '.monaco-workbench .editor-group-container',
  '.monaco-workbench .editor-container',
  '.monaco-workbench .part.editor .title',
  '.monaco-workbench .part.editor .title .tabs-and-actions-container',
  '.monaco-workbench .part.editor .title .tab',
  '.monaco-workbench .part.editor .title .tab-fill',
  '.monaco-workbench .minimap',
  '.monaco-workbench .monaco-editor',
  '.monaco-workbench .monaco-editor .margin',
  '.monaco-workbench .monaco-editor-background',
  '.monaco-workbench .monaco-editor .inputarea.ime-input',
  '.monaco-workbench .xterm .xterm-viewport',
];
// Widgets VS Code paints with a theme color's value rather than its variable. Each is pointed back at
// its variable, which the see-through declarations have already rewritten.
const INLINE_PAINTS = {
  '.monaco-workbench .terminal.xterm': 'terminal.background',
  '.monaco-workbench .xterm .xterm-scrollable-element': 'terminal.background',
  '.monaco-workbench .notifications-center-header': 'notificationCenterHeader.background',
  '.monaco-workbench .notification-toast': 'notifications.background',
};
// Canvases that paint a theme background into their pixels, which CSS can't clear, so an SVG filter
// keys that color out (see updateKeys). colors lists the theme colors the canvas uses, first set wins.
// The minimap and the overview ruler (the strip under the scroll bar) paint the editor background.
// The terminal's GPU renderer (xterm's WebGL canvas) paints terminal.background, or without one the
// color of the part it sits in.
const terminalCanvas = (...parts) => parts.map((part) => `.monaco-workbench .part.${part} .xterm-screen > canvas`);
const KEYED_CANVASES = [
  { id: 'background-view-editor-key', colors: ['editor.background'], selectors: ['.monaco-workbench .minimap canvas:not(.minimap-decorations-layer)', '.monaco-workbench .monaco-editor .decorationsOverviewRuler'] },
  { id: 'background-view-panel-terminal-key', colors: ['terminal.background', 'panel.background'], selectors: terminalCanvas('panel') },
  { id: 'background-view-editor-terminal-key', colors: ['terminal.background', 'editor.background'], selectors: terminalCanvas('editor') },
  { id: 'background-view-sidebar-terminal-key', colors: ['terminal.background', 'sideBar.background'], selectors: terminalCanvas('sidebar', 'auxiliarybar') },
];
// VS Code paints tabs and the current line from the theme service (inline styles and
// theme rules, not variables), so they need their own !important rules.
const SEE_THROUGH_RULES = `${FIXED_BACKGROUNDS.join(',\n')} { background-color: transparent !important; }
${Object.entries(INLINE_PAINTS).map(([selector, key]) => `${selector} { background-color: var(${variableOf(key)}) !important; }`).join('\n')}
.monaco-workbench .part.editor .title .tab.active { background-color: var(${variableOf('tab.activeBackground')}) !important; }
.monaco-workbench .monaco-editor .view-overlays .current-line,
.monaco-workbench .monaco-editor .margin-view-overlays .current-line { background-color: #ffffff12 !important; }
${KEYED_CANVASES.map(({ id, selectors }) => `${selectors.join(',\n')} { filter: url(#${id}); }`).join('\n')}`;

// The page's own elements and observers, made the first time see-through turns on.
let seeThroughStyle = null;
// Each keyed canvas's filter matrix and the color it keys, by filter id.
const keys = new Map();
// A theme change rewrites the theme's <style>, and the stylesheet is rebuilt from it.
let themeObserver = null;
// VS Code sends a webview a new theme by rewriting its <html style>.
let webviewThemeObserver = null;
function createElements() {
  themeObserver = new MutationObserver(() => applyTheme());
  webviewThemeObserver = new MutationObserver((records) => {
    for (const { target } of records) coverWebview(target.ownerDocument, true);
  });
  seeThroughStyle = document.createElement('style');
  document.head.append(seeThroughStyle);
  // One SVG filter per keyed canvas, which turns pixels near the background's luminance transparent
  // and keeps the rest (code shapes, error marks, terminal text) opaque.
  const SVG = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.style.position = 'absolute';
  for (const { id } of KEYED_CANVASES) {
    const filter = document.createElementNS(SVG, 'filter');
    filter.id = id;
    filter.setAttribute('color-interpolation-filters', 'sRGB');
    const matrix = document.createElementNS(SVG, 'feColorMatrix');
    matrix.setAttribute('type', 'matrix');
    filter.append(matrix);
    svg.append(filter);
    keys.set(id, { matrix, color: '' });
  }
  document.body.append(svg);
}

// The <style> VS Code writes the theme's variables into.
function themeStyle() {
  for (const style of document.querySelectorAll('style')) {
    if (style !== seeThroughStyle && style.textContent.includes('--vscode-editor-background:')) return style;
  }
  return null;
}
// The --vscode-* variables in a declaration block (a style rule's or an element's), as [name, value] pairs.
const vscodeVariables = (declarations) => [...declarations]
  .filter((name) => name.startsWith('--vscode-'))
  .map((name) => [name, declarations.getPropertyValue(name).trim()]);
const themeVariables = (style) => [...(style?.sheet?.cssRules ?? [])].flatMap((rule) => (rule.style ? vscodeVariables(rule.style) : []));

// Sets each key filter to its canvas's background, read from the theme's own variables:
// the see-through rules override them, so the computed style can't be used.
function updateKeys(variables) {
  const theme = new Map(variables);
  for (const { id, colors } of KEYED_CANVASES) {
    const key = keys.get(id);
    const color = colors.map((name) => theme.get(variableOf(name))).find(Boolean);
    if (!color || color === key.color) continue;
    key.color = color;
    const probe = document.createElement('div');
    probe.style.color = color;
    document.body.append(probe);
    // Theme colors are hex, so the computed color is rgb(r, g, b) or rgba(r, g, b, a).
    const channels = getComputedStyle(probe).color.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
    probe.remove();
    const luminance = (0.299 * channels[0] + 0.587 * channels[1] + 0.114 * channels[2]) / 255;
    const gain = 4 * (luminance < 0.5 ? 1 : -1);
    key.matrix.setAttribute('values', `1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  ${0.299 * gain} ${0.587 * gain} ${0.114 * gain} 0 ${-luminance * gain}`);
  }
}

// Rebuilds the page's see-through stylesheet from the current theme.
function applyTheme() {
  const variables = themeVariables(themeStyle());
  seeThroughStyle.textContent = `.monaco-workbench {${seeThroughDeclarations(variables)}}\n${SEE_THROUGH_RULES}\n${uncoveredPartRules(variables, coveredAreas)}`;
  updateKeys(variables);
}

// Each workbench part with the theme color that fills it. A part with no picture under it (the editor
// while only the side bar has an image, say) is filled with that color, so it looks as it does without
// See-through instead of showing the page's black backing. The part also gets the theme's own surface
// variables back, because VS Code paints some parts from them with more specific rules
// (.monaco-workbench.floating-panels .part.panel, say).
const PART_COLORS = {
  editor: 'editor.background',
  sidebar: 'sideBar.background',
  auxiliarybar: 'sideBar.background',
  panel: 'panel.background',
  activitybar: 'activityBar.background',
  statusbar: 'statusBar.background',
  titlebar: 'titleBar.activeBackground',
};
export function uncoveredPartRules(variables, covered) {
  if (covered.has('fullscreen')) return '';
  const theme = new Map(variables);
  const surfaces = variables
    .filter(([name]) => SURFACE_VARIABLES.has(name))
    .map(([name, value]) => `${name}: ${value} !important;`)
    .join(' ');
  return Object.entries(PART_COLORS)
    .filter(([part, key]) => !covered.has(part) && theme.has(variableOf(key)))
    .map(([part, key]) => `.monaco-workbench .part.${part} { ${surfaces} background-color: ${theme.get(variableOf(key))} !important; }`)
    .join('\n');
}

// Webviews (extension panes such as this one, Pokechi or VS Code Pokémon) get the theme as
// inline variables on their <html>. In code-server each is a same-origin host frame
// (iframe.webview) holding a content frame, which VS Code replaces when the view's HTML changes.
// The page adopts the same overrides into each content document, rebuilt when its theme changes.
// Cross-origin webviews (VS Code Web) keep their colors.
const webviewSheets = new WeakMap();
function coverWebview(content, enabled) {
  const root = content.documentElement;
  let entry = webviewSheets.get(content);
  if (!entry) {
    if (!enabled) return;
    entry = { sheet: new content.defaultView.CSSStyleSheet(), theme: null };
    webviewSheets.set(content, entry);
  }
  const theme = root.getAttribute('style') ?? '';
  if (enabled && entry.theme !== theme) {
    entry.theme = theme;
    entry.sheet.replaceSync(`html {${seeThroughDeclarations(vscodeVariables(root.style))}}\nhtml, body { background-color: transparent !important; }`);
  }
  const adopted = content.adoptedStyleSheets.includes(entry.sheet);
  if (enabled && !adopted) content.adoptedStyleSheets = [...content.adoptedStyleSheets, entry.sheet];
  if (!enabled && adopted) content.adoptedStyleSheets = content.adoptedStyleSheets.filter((existing) => existing !== entry.sheet);
}
// A cross-origin frame's document can't be read.
const readDocument = (frame) => {
  try {
    return frame.contentDocument;
  } catch {
    return null;
  }
};
// The content documents of the same-origin webviews now in the page.
const webviewDocuments = () => [...document.querySelectorAll('iframe.webview')]
  .flatMap((host) => [...(readDocument(host)?.querySelectorAll('iframe') ?? [])])
  .map(readDocument)
  .filter((content) => content?.documentElement);

function coverFrame(frame) {
  const content = readDocument(frame);
  if (!content?.documentElement) return;
  coverWebview(content, true);
  webviewThemeObserver.observe(content.documentElement, { attributes: true, attributeFilter: ['style'] });
}
// A frame's load event doesn't bubble, but a capturing listener on its document hears it:
// the page hears each host frame load, and each host document hears its content frames load.
function watchWebviews(signal) {
  const watched = new WeakSet();
  const watchHost = (host) => {
    const hostDocument = readDocument(host);
    if (!hostDocument || watched.has(hostDocument)) return;
    watched.add(hostDocument);
    hostDocument.addEventListener('load', ({ target }) => { if (target.tagName === 'IFRAME') coverFrame(target); }, { capture: true, signal });
    for (const frame of hostDocument.querySelectorAll('iframe')) coverFrame(frame);
  };
  document.addEventListener('load', ({ target }) => { if (target.matches?.('iframe.webview')) watchHost(target); }, { capture: true, signal });
  for (const host of document.querySelectorAll('iframe.webview')) watchHost(host);
}

// Watches the theme's <style> for theme changes. Cached pictures can turn see-through on before
// VS Code writes that <style>, so until it appears the page waits for it in <head>.
function observeTheme(signal) {
  const observe = (style) => themeObserver.observe(style, { childList: true, characterData: true, subtree: true });
  const style = themeStyle();
  if (style) return observe(style);
  const waiting = new MutationObserver(() => {
    const found = themeStyle();
    if (!found) return;
    waiting.disconnect();
    applyTheme();
    observe(found);
  });
  waiting.observe(document.head, { childList: true, subtree: true, characterData: true });
  signal.addEventListener('abort', () => waiting.disconnect(), { once: true });
}

// Aborted when see-through turns off, which removes the webview listeners.
let watching = null;
// The areas with a picture under them, e.g. Set { 'editor', 'sidebar' } or Set { 'fullscreen' }.
let coveredAreas = new Set(['fullscreen']);

export function setSeeThrough(enabled, covered = new Set(['fullscreen'])) {
  const coveredChanged = [...covered].sort().join() !== [...coveredAreas].sort().join();
  coveredAreas = new Set(covered);
  if (enabled && watching && coveredChanged) applyTheme();
  if (enabled === Boolean(watching)) return;
  if (enabled) {
    if (!seeThroughStyle) createElements();
    watching = new AbortController();
    applyTheme();
    observeTheme(watching.signal);
    watchWebviews(watching.signal);
  } else {
    watching.abort();
    watching = null;
    themeObserver.disconnect();
    webviewThemeObserver.disconnect();
    seeThroughStyle.textContent = '';
    for (const content of webviewDocuments()) coverWebview(content, false);
  }
}
