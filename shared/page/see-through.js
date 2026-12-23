// See-through UI: VS Code publishes every theme color as a --vscode-* CSS variable, and its parts,
// widgets and extension views paint their backgrounds with them. Each background variable is rewritten
// from the theme's own value: the shell's surfaces below are cleared, and everything drawn over them
// (menus, quick open, dropdowns, hovers, inputs, highlights) keeps its color at OVERLAY_PERCENT, so the
// picture (a video or an image) shows through. A widget or extension color VS Code adds later is covered without being listed.
//
// Nothing here runs while see-through is off. While it is on, the page reacts only to events:
// a theme change, and a webview frame loading.
//
// Colors the user's settings set (workbench.colorCustomizations) are kept: the host writes their keys
// for each window (shared/host/custom-colors.js), and the rules leave those alone. So a title bar, status
// bar or activity bar colored per branch by Themetree or Peacock keeps its color, and so do custom
// borders and a custom current-line color. Other custom backgrounds (editor, side bar, panel) are cleared.
//
// Each page script (Background Video's player, Background Images) makes its own instance with
// createSeeThrough(owner), with its own <style>, filters and webview sheets. Its rules only reach the
// parts its pictures cover, so the two never undo each other: identical rules from both are harmless,
// and turning one off leaves the other's in place.
import { partSelector } from './parts.js';
import { resolveWindowKey } from './window-key.js';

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
// The window strips a custom color keeps opaque, with the part each one paints. VS Code paints a part's
// color inline, which the cleared parts' !important rule would hide.
const KEPT_PART_COLORS = {
  'titleBar.activeBackground': '.part.titlebar',
  'titleBar.inactiveBackground': '.part.titlebar.inactive',
  'statusBar.background': '.part.statusbar',
  'activityBar.background': '.part.activitybar',
};
// The tab strips of the editor, the side bars and the panel. The editor paints a strip from one variable
// and the selected tab from another, and writes both with the theme's opaque colors, not as --vscode-*
// variables. A strip keeps the theme's tab-strip color at OVERLAY_PERCENT, and the selected tab its
// part's own color at OVERLAY_PERCENT on top of that, so the selected tab still stands out.
const TAB_STRIP_VARIABLE = '--modern-ui-connected-tab-strip-background';
const TAB_STRIP_COLOR = 'editorGroupHeader.tabsBackground';
const SELECTED_TAB_VARIABLE = '--modern-ui-connected-tab-surface';
const SELECTED_TAB_COLORS = { editor: 'editor.background', sidebar: 'sideBar.background', auxiliarybar: 'sideBar.background', panel: 'panel.background' };
const CURRENT_LINE_COLORS = ['editor.lineHighlightBackground', 'editor.lineHighlightBorder'];
const variableOf = (key) => `--vscode-${key.replace(/\./g, '-')}`;
const SURFACE_VARIABLES = new Set(SURFACES.map(variableOf));
const FIXED_VARIABLES = Object.fromEntries(Object.entries(FIXED_COLORS).map(([key, value]) => [variableOf(key), value]));

// Which of custom (color keys from the user's settings, e.g. ['statusBar.background', 'sideBar.border'])
// the rules leave alone, as variable names: every one, except a surface outside KEPT_PART_COLORS.
function keptVariables(custom) {
  return new Set(custom.filter((key) => key in KEPT_PART_COLORS || !SURFACES.includes(key)).map(variableOf));
}

// VS Code writes a theme color that isn't opaque as rgba(), e.g. '#111111ef' as 'rgba(17, 17, 17, 0.94)'.
const RGB_COLOR = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i;

// A theme color at OVERLAY_PERCENT of its opacity, e.g. '#252526' → '#25252699'. Hex and rgba() keep the
// computed color rgba(), which webviews parse: Mermaid's preview theme drops color-mix()'s color(srgb …)
// and falls back to cream nodes. Any other form is mixed by the browser.
function overlayColor(value) {
  const rgb = RGB_COLOR.exec(value);
  if (rgb) return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${Number((Number(rgb[4] ?? 1) * OVERLAY_PERCENT / 100).toFixed(3))})`;
  const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(value)?.[1];
  if (!hex) return `color-mix(in srgb, ${value} ${OVERLAY_PERCENT}%, transparent)`;
  const digits = hex.length <= 4 ? [...hex].map((digit) => digit + digit).join('') : hex;
  const alpha = digits.length === 8 ? parseInt(digits.slice(6), 16) : 255;
  const scaled = Math.round((alpha * OVERLAY_PERCENT) / 100).toString(16).padStart(2, '0');
  return `#${digits.slice(0, 6)}${scaled}`;
}

// The overriding declarations for a theme's variables, given as [name, value] pairs. kept holds the
// variables to leave as they are (keptVariables).
export function seeThroughDeclarations(variables, kept = new Set()) {
  const declarations = ['--modern-ui-shell-background: transparent !important;'];
  for (const name of SURFACE_VARIABLES) if (!kept.has(name)) declarations.push(`${name}: transparent !important;`);
  for (const [name, value] of variables) {
    if (!/background/i.test(name) || SURFACE_VARIABLES.has(name) || name in FIXED_VARIABLES || kept.has(name)) continue;
    declarations.push(`${name}: ${overlayColor(value)} !important;`);
  }
  for (const [name, value] of Object.entries(FIXED_VARIABLES)) if (!kept.has(name)) declarations.push(`${name}: ${value} !important;`);
  return declarations.join('');
}

// The rules for the tab strips (see TAB_STRIP_VARIABLE), given the theme's variables, the covered
// areas' roots and the parts they reach, e.g. ['sidebar'] or every part for a full-window picture.
function tabStripRules(variables, roots, parts) {
  const theme = new Map(variables);
  const strip = theme.get(variableOf(TAB_STRIP_COLOR));
  const selected = parts.flatMap((part) => {
    const color = theme.get(variableOf(SELECTED_TAB_COLORS[part]));
    return color ? [`${partSelector(part)} { ${SELECTED_TAB_VARIABLE}: ${overlayColor(color)} !important; }`] : [];
  });
  return [...(strip ? [`${roots.join(',\n')} { ${TAB_STRIP_VARIABLE}: ${overlayColor(strip)} !important; }`] : []), ...selected];
}

// A webview may use a cleared surface as a text color: V-NOC's tooltip is the editor's foreground with
// text in var(--background), its name for var(--vscode-editor-background). So each webview also gets a
// text copy of every surface, e.g. --see-through-video-text--vscode-editor-background, with the theme's own value.
const textPrefix = (owner) => `--see-through-${owner}-text`;
export function textCopyDeclarations(variables, owner) {
  return variables.filter(([name]) => SURFACE_VARIABLES.has(name)).map(([name, value]) => `${textPrefix(owner)}${name}: ${value};`).join('');
}

const VARIABLE_NAME = /var\(\s*(--[\w-]+)/g;
const usesAny = (value, names) => [...value.matchAll(VARIABLE_NAME)].some(([, name]) => names.has(name));

// value with each var() of a cleared name trying its text copy first, e.g. 'var(--background)' →
// 'var(--see-through-video-text--background, var(--background))'. With see-through off the copy is
// undefined, so the original applies and nothing has to be undone. A copy of one of the webview's own
// names is written with orElseOriginal false, so that copy is undefined too while its owner is off.
function withTextCopies(value, cleared, prefix, orElseOriginal = true) {
  const start = value.indexOf('var(');
  if (start < 0) return value;
  let end = start + 3;
  let depth = 0;
  do {
    if (value[end] === '(') depth += 1;
    if (value[end] === ')') depth -= 1;
    end += 1;
  } while (depth && end < value.length);
  const original = value.slice(start, end);
  const comma = original.indexOf(',');
  const rewritten = comma < 0 ? original : `${original.slice(0, comma + 1)}${withTextCopies(original.slice(comma + 1, -1), cleared, prefix, orElseOriginal)})`;
  const name = new RegExp(VARIABLE_NAME.source).exec(original)?.[1];
  const copy = orElseOriginal ? `var(${prefix}${name}, ${rewritten})` : `var(${prefix}${name})`;
  return `${value.slice(0, start)}${cleared.has(name) ? copy : rewritten}${withTextCopies(value.slice(end), cleared, prefix, orElseOriginal)}`;
}

// Every rule with declarations in a stylesheet, however deeply nested (@layer, @media, @import).
// A stylesheet from another origin can't be read and gives none.
function declarationRules(sheet) {
  try {
    return [...sheet.cssRules].flatMap((rule) => [...(rule.style ? [rule] : []), ...(rule.cssRules ? declarationRules(rule) : []), ...(rule.styleSheet ? declarationRules(rule.styleSheet) : [])]);
  } catch {
    return [];
  }
}

// Points a webview's text colors that use a cleared surface at the text copies, in its own stylesheets,
// so the cascade stays as the webview wrote it. Safe to repeat, and each owner's rewrite keeps the others'.
export function keepTextColors(styleSheets, owner) {
  const prefix = textPrefix(owner);
  const rules = [...styleSheets].flatMap(declarationRules);
  // The surfaces, and the webview's own names for them, e.g. --background: var(--vscode-editor-background).
  const cleared = new Set(SURFACE_VARIABLES);
  for (let found = true; found;) {
    found = false;
    for (const rule of rules) {
      for (const name of rule.style) {
        if (!name.startsWith('--') || name.startsWith('--vscode-') || name.startsWith('--see-through-') || cleared.has(name)) continue;
        if (!usesAny(rule.style.getPropertyValue(name), cleared)) continue;
        cleared.add(name);
        found = true;
      }
    }
  }
  for (const rule of rules) {
    for (const name of [...rule.style]) {
      const value = rule.style.getPropertyValue(name);
      const priority = rule.style.getPropertyPriority(name);
      // Every declaration of one of the webview's names gets a copy, so a copy follows its name's cascade.
      if (cleared.has(name) && !SURFACE_VARIABLES.has(name)) rule.style.setProperty(`${prefix}${name}`, withTextCopies(value, cleared, prefix, false), priority);
      else if (name === 'color' && usesAny(value, cleared) && !value.includes(`var(${prefix}`)) rule.style.setProperty(name, withTextCopies(value, cleared, prefix), priority);
    }
  }
}

// The shell layout around the parts, cleared whenever any area is covered. Where no part paints over
// them (the gaps between parts) the page's black backing shows.
const ANCESTORS = ['.monaco-workbench', '.monaco-workbench .monaco-grid-view', '.monaco-workbench .split-view-view'];
// Containers inside a covered area that VS Code paints with the theme's color itself, not its
// variable, so they are cleared directly.
const AREA_BACKGROUNDS = [
  '.editor-group-container',
  '.editor-container',
  '.minimap',
  '.monaco-editor',
  '.monaco-editor .margin',
  '.monaco-editor-background',
  '.monaco-editor .inputarea.ime-input',
  '.xterm .xterm-viewport',
];
const EDITOR_TITLE = ['.title', '.title .tab', '.title .tab-fill'];
// The editor's tab strip, which VS Code paints inline. An editor without the strip variable has it cleared.
const EDITOR_TAB_STRIP = '.title .tabs-and-actions-container';
// Widgets VS Code paints with a theme color's value rather than its variable. Each is pointed back at
// its variable, which the see-through declarations have already rewritten.
const INLINE_PAINTS = { '.terminal.xterm': 'terminal.background', '.xterm .xterm-scrollable-element': 'terminal.background' };
// Notifications float over the whole window, so only a full-window picture makes them see-through.
const WINDOW_INLINE_PAINTS = { '.notifications-center-header': 'notificationCenterHeader.background', '.notification-toast': 'notifications.background' };
// Canvases that paint a theme background into their pixels, which CSS can't clear, so an SVG filter
// keys that color out (see updateKeys). colors lists the theme colors the canvas uses, first set wins.
// The minimap and the overview ruler (the strip under the scroll bar) paint the editor background.
const KEYED_CANVASES = [
  { name: 'editor-key', colors: ['editor.background'], selectors: ['.minimap canvas:not(.minimap-decorations-layer)', '.monaco-editor .decorationsOverviewRuler'] },
];
const filterId = (owner, name) => `background-view-${owner}-${name}`;
// Marks each instance's <style>, so no instance mistakes another's for the theme's.
const STYLE_ATTRIBUTE = 'data-background-view-see-through';

// The page's stylesheet for the covered areas, e.g. Set { 'sidebar' } or Set { 'fullscreen' }, given
// the theme's variables as [name, value] pairs. owner names this instance's filters. custom lists the
// color keys the user's settings set, e.g. ['statusBar.background'].
export function seeThroughRules(variables, covered, owner, custom = []) {
  const fullscreen = covered.has('fullscreen');
  // Each covered area's root: the variables are rewritten there, and its containers cleared under it.
  const roots = fullscreen ? ['.monaco-workbench'] : [...covered].map(partSelector);
  if (!roots.length) return '';
  const parts = fullscreen ? ['.monaco-workbench .part'] : roots;
  const editorCovered = fullscreen || covered.has('editor');
  const kept = keptVariables(custom);
  const under = (selectors) => roots.flatMap((root) => selectors.map((selector) => `${root} ${selector}`));
  const paint = (paints) => Object.entries(paints).map(([selector, key]) => `${under([selector]).join(',\n')} { background-color: var(${variableOf(key)}) !important; }`);
  const cleared = [
    ...ANCESTORS,
    ...parts.flatMap((part) => [part, `${part} > .content`]),
    ...under(AREA_BACKGROUNDS),
    ...(editorCovered ? EDITOR_TITLE.map((selector) => `${partSelector('editor')} ${selector}`) : []),
  ];
  // VS Code paints tabs and the current line from the theme service (inline styles and theme rules,
  // not variables), so they need their own !important rules.
  return [
    'body { background-color: #000 !important; }',
    `${roots.join(',\n')} {${seeThroughDeclarations(variables, kept)}}`,
    `${cleared.join(',\n')} { background-color: transparent !important; }`,
    // More specific than the cleared parts, so a kept strip color wins.
    ...Object.entries(KEPT_PART_COLORS).filter(([key]) => custom.includes(key)).map(([key, part]) => `.monaco-workbench ${part} { background-color: var(${variableOf(key)}) !important; }`),
    ...tabStripRules(variables, roots, Object.keys(SELECTED_TAB_COLORS).filter((part) => fullscreen || covered.has(part))),
    ...paint(INLINE_PAINTS),
    ...(fullscreen ? paint(WINDOW_INLINE_PAINTS) : []),
    ...(editorCovered ? [
      `${partSelector('editor')} ${EDITOR_TAB_STRIP} { background-color: var(${TAB_STRIP_VARIABLE}, transparent) !important; }`,
      `${partSelector('editor')} .title .tab.active { background-color: var(${SELECTED_TAB_VARIABLE}, var(${variableOf('tab.activeBackground')})) !important; }`,
    ] : []),
    ...(CURRENT_LINE_COLORS.some((key) => custom.includes(key)) ? [] : [`${under(['.monaco-editor .view-overlays .current-line', '.monaco-editor .margin-view-overlays .current-line']).join(',\n')} { background-color: #ffffff12 !important; }`]),
    ...KEYED_CANVASES.map(({ name, selectors }) => `${under(selectors).join(',\n')} { filter: url(#${filterId(owner, name)}); }`),
  ].join('\n');
}

// The text that marks the <style> VS Code writes the theme's variables into.
export const THEME_STYLE_TEXT = '--vscode-editor-background:';
function themeStyle() {
  for (const style of document.querySelectorAll('style')) {
    if (!style.hasAttribute(STYLE_ATTRIBUTE) && style.textContent.includes(THEME_STYLE_TEXT)) return style;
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
// keys holds each keyed canvas's filter matrix and the color it keys, by name.
function updateKeys(keys, variables) {
  const theme = new Map(variables);
  for (const { name, colors } of KEYED_CANVASES) {
    const key = keys.get(name);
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

// A cross-origin frame's document can't be read.
const readDocument = (frame) => {
  try {
    return frame.contentDocument;
  } catch {
    return null;
  }
};
// The content documents of the same-origin webviews now in page, a window's document.
const webviewDocuments = (page) => [...page.querySelectorAll('iframe.webview')]
  .flatMap((host) => [...(readDocument(host)?.querySelectorAll('iframe') ?? [])])
  .map(readDocument)
  .filter((content) => content?.documentElement);

// After a theme or color change, the host may write the window's keys a moment after the page restyles,
// so they are read again at these delays.
const CUSTOM_COLORS_READS_MS = [0, 500, 2000];

// A page script's see-through, e.g. createSeeThrough('video', colorsUrl).set(true, new Set(['editor'])).
// colorsUrl is the folder the host writes each window's custom color keys to (shared/host/custom-colors.js).
export function createSeeThrough(owner, colorsUrl) {
  // The instance's own elements and observers, made the first time it turns on.
  let seeThroughStyle = null;
  const keys = new Map();
  // The <svg> holding the key filters, and its copy in each floating window. The workbench copies this
  // page's stylesheets into a floating window but not the filters they name, so the minimap there would
  // keep its opaque background.
  let filters = null;
  const floatingFilters = new Map();
  // The documents of the main window and of each floating window.
  const pages = () => [document, ...[...floatingFilters.keys()].map((target) => target.document)];
  function copyFilters() {
    for (const [target, copy] of floatingFilters) {
      copy?.remove();
      const next = watching ? filters.cloneNode(true) : null;
      if (next) target.document.body.append(next);
      floatingFilters.set(target, next);
    }
  }
  // A theme change rewrites the theme's <style>, and the stylesheet is rebuilt from it.
  let themeObserver = null;
  // VS Code sends a webview a new theme by rewriting its <html style>.
  let webviewThemeObserver = null;
  // Aborted when see-through turns off, which removes the webview listeners.
  let watching = null;
  // The areas with a picture under them, e.g. Set { 'editor', 'sidebar' } or Set { 'fullscreen' }.
  let coveredAreas = new Set();
  // The color keys this window's settings set, e.g. ['statusBar.background'], and the pending reads.
  let customColors = [];
  let colorReads = [];

  // A window opened for the first time may load before its extension host writes the file, so a
  // missing one is read again after 1, 2, 4 and 8 seconds.
  async function readCustomColors(attempt = 0) {
    const key = await resolveWindowKey();
    if (!key || !colorsUrl) return;
    try {
      const response = await fetch(new URL(`${key}.json`, colorsUrl), { cache: 'no-cache' });
      if (response.status === 404 && attempt < 4) {
        colorReads.push(setTimeout(() => readCustomColors(attempt + 1), 1000 * 2 ** attempt));
        return;
      }
      const keys = response.ok ? await response.json() : [];
      if (!Array.isArray(keys) || JSON.stringify(keys) === JSON.stringify(customColors)) return;
      customColors = keys.filter((name) => typeof name === 'string');
      if (watching) applyTheme();
    } catch {
      // Keep the last keys.
    }
  }
  function scheduleColorReads() {
    for (const timer of colorReads) clearTimeout(timer);
    colorReads = CUSTOM_COLORS_READS_MS.map((delay) => setTimeout(() => readCustomColors(4), delay));
  }

  function createElements() {
    themeObserver = new MutationObserver(() => {
      applyTheme();
      scheduleColorReads();
    });
    webviewThemeObserver = new MutationObserver((records) => {
      for (const { target } of records) coverWebview(target.ownerDocument, true);
    });
    seeThroughStyle = document.createElement('style');
    seeThroughStyle.setAttribute(STYLE_ATTRIBUTE, owner);
    document.head.append(seeThroughStyle);
    // One SVG filter per keyed canvas, which turns pixels near the background's luminance transparent
    // and keeps the rest (code shapes, error marks, terminal text) opaque.
    const SVG = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    svg.style.position = 'absolute';
    for (const { name } of KEYED_CANVASES) {
      const filter = document.createElementNS(SVG, 'filter');
      filter.id = filterId(owner, name);
      filter.setAttribute('color-interpolation-filters', 'sRGB');
      const matrix = document.createElementNS(SVG, 'feColorMatrix');
      matrix.setAttribute('type', 'matrix');
      filter.append(matrix);
      svg.append(filter);
      keys.set(name, { matrix, color: '' });
    }
    document.body.append(svg);
    filters = svg;
  }

  // Rebuilds the instance's stylesheet from the current theme.
  function applyTheme() {
    const variables = themeVariables(themeStyle());
    seeThroughStyle.textContent = seeThroughRules(variables, coveredAreas, owner, customColors);
    updateKeys(keys, variables);
    copyFilters();
  }

  // Webviews (extension panes such as this one, Pokechi or VS Code Pokémon) get the theme as
  // inline variables on their <html>. In code-server each is a same-origin host frame
  // (iframe.webview) holding a content frame, which VS Code replaces when the view's HTML changes.
  // The instance adopts the same overrides into each content document, rebuilt when its theme changes.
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
      const variables = vscodeVariables(root.style);
      // A frame whose root has a dark color-scheme, e.g. ':root { color-scheme: light dark }' on a Mac in
      // dark mode, gets an opaque backdrop from the browser (#121212 in Chrome, #1e1e1e in Safari), so the
      // root takes the host frame's scheme, as in a webview that sets none.
      entry.sheet.replaceSync(`html {${seeThroughDeclarations(variables)}${textCopyDeclarations(variables, owner)} color-scheme: normal !important; }\nhtml, body { background-color: transparent !important; }`);
      keepTextColors(content.styleSheets, owner);
    }
    const adopted = content.adoptedStyleSheets.includes(entry.sheet);
    if (enabled && !adopted) content.adoptedStyleSheets = [...content.adoptedStyleSheets, entry.sheet];
    if (!enabled && adopted) content.adoptedStyleSheets = content.adoptedStyleSheets.filter((existing) => existing !== entry.sheet);
  }

  function coverFrame(frame) {
    const content = readDocument(frame);
    if (!content?.documentElement) return;
    coverWebview(content, true);
    webviewThemeObserver.observe(content.documentElement, { attributes: true, attributeFilter: ['style'] });
  }
  // A frame's load event doesn't bubble, but a capturing listener on its document hears it:
  // page, a window's document, hears each host frame load, and each host document hears its content
  // frames load. A floating window's elements fail 'instanceof Element', which is the main window's class.
  function watchWebviews(signal, page) {
    const watched = new WeakSet();
    const watchHost = (host) => {
      const hostDocument = readDocument(host);
      if (!hostDocument || watched.has(hostDocument)) return;
      watched.add(hostDocument);
      hostDocument.addEventListener('load', ({ target }) => { if (target.tagName === 'IFRAME') coverFrame(target); }, { capture: true, signal });
      for (const frame of hostDocument.querySelectorAll('iframe')) coverFrame(frame);
    };
    page.addEventListener('load', ({ target }) => { if (target.matches?.('iframe.webview')) watchHost(target); }, { capture: true, signal });
    for (const host of page.querySelectorAll('iframe.webview')) watchHost(host);
  }

  // Watches the theme's <style> for theme changes. Cached pictures can turn see-through on before
  // VS Code writes that <style>, so until it appears the instance waits for it in <head>.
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

  // Turns see-through on for the covered areas, or off when nothing is covered.
  function set(enabled, covered) {
    const on = enabled && covered.size > 0;
    const coveredChanged = [...covered].sort().join() !== [...coveredAreas].sort().join();
    coveredAreas = new Set(covered);
    if (on && watching && coveredChanged) applyTheme();
    if (on === Boolean(watching)) return;
    if (on) {
      if (!seeThroughStyle) createElements();
      watching = new AbortController();
      applyTheme();
      readCustomColors();
      observeTheme(watching.signal);
      for (const page of pages()) watchWebviews(watching.signal, page);
    } else {
      watching.abort();
      watching = null;
      for (const timer of colorReads) clearTimeout(timer);
      colorReads = [];
      themeObserver.disconnect();
      webviewThemeObserver.disconnect();
      seeThroughStyle.textContent = '';
      for (const content of pages().flatMap(webviewDocuments)) coverWebview(content, false);
      copyFilters();
    }
  }

  // Keeps a copy of the key filters in target, a floating window (floating-windows.js), and covers the
  // webviews there, while see-through is on. Returns a function that stops, for when the window closes.
  function addWindow(target) {
    floatingFilters.set(target, null);
    copyFilters();
    if (watching) watchWebviews(watching.signal, target.document);
    return () => {
      floatingFilters.get(target)?.remove();
      floatingFilters.delete(target);
    };
  }
  return { set, addWindow };
}
