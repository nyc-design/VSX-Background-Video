// A stand-in for the `vscode` and `webdav` modules, so each extension's src/extension.js loads
// under node --test. state.config holds settings by full key, e.g. 'backgroundVideo.webdavSources'. Tests change `state` to script the user's answers and failures.
import Module from 'node:module';

export const state = {};

export function resetState(overrides = {}) {
  for (const key of Object.keys(state)) delete state[key];
  Object.assign(state, {
    appRoot: '',
    config: { 'backgroundVideo.webdavSources': [] },
    failConfigUpdate: false,
    secrets: new Map(),
    inputs: [],
    quickPicks: [],
    configListeners: [],
    themeKind: 2,
    themeListeners: [],
    windowStateListeners: [],
    warningChoice: undefined,
    warnings: [],
    infos: [],
    errors: [],
    executed: [],
    registered: {},
    webviewProviders: {},
    listings: [],
    listingFails: false,
    ...overrides,
  });
  return state;
}
resetState();

class EventEmitter {
  constructor() {
    this.listeners = [];
    this.event = (listener) => {
      this.listeners.push(listener);
      return { dispose() {} };
    };
  }

  fire(value) {
    for (const listener of this.listeners) listener(value);
  }
}

const vscode = {
  EventEmitter,
  TreeItem: class {
    constructor(label, collapsibleState) {
      Object.assign(this, { label, collapsibleState });
    }
  },
  ThemeIcon: class {
    constructor(id) {
      this.id = id;
    }
  },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1 },
  ConfigurationTarget: { Global: 1 },
  ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
  ProgressLocation: { Notification: 15 },
  StatusBarAlignment: { Right: 2 },
  Uri: {
    joinPath: (base, ...parts) => ({ toString: () => [String(base), ...parts].join('/') }),
    file: (fsPath) => ({ fsPath, toString: () => `file://${fsPath}` }),
  },
  env: {
    get appRoot() {
      return state.appRoot;
    },
  },
  workspace: {
    getConfiguration: (section) => ({
      get: (key, fallback) => state.config[`${section}.${key}`] ?? fallback,
      inspect: (key) => ({ globalValue: state.config[`${section}.${key}`] }),
      async update(key, value) {
        if (state.failConfigUpdate) throw new Error('Unable to write into user settings');
        const changed = `${section}.${key}`;
        state.config[changed] = value;
        for (const listener of state.configListeners) listener({ affectsConfiguration: (section) => changed === section || changed.startsWith(`${section}.`) });
      },
    }),
    get workspaceFolders() {
      return state.workspaceFolders;
    },
    get workspaceFile() {
      return state.workspaceFile;
    },
    onDidChangeConfiguration(listener) {
      state.configListeners.push(listener);
      return { dispose() {} };
    },
  },
  window: {
    get activeColorTheme() {
      return { kind: state.themeKind };
    },
    onDidChangeActiveColorTheme(listener) {
      state.themeListeners.push(listener);
      return { dispose() {} };
    },
    // A test gives the window the focus with: for (const listener of state.windowStateListeners) listener({ focused: true }).
    onDidChangeWindowState(listener) {
      state.windowStateListeners.push(listener);
      return { dispose() {} };
    },
    showInputBox: async () => state.inputs.shift(),
    // Picks the item whose value is next in state.quickPicks, or cancels.
    async showQuickPick(items) {
      const value = state.quickPicks.shift();
      return items.find((item) => item.value === value);
    },
    withProgress: (options, task) => task(),
    async showWarningMessage(...args) {
      state.warnings.push(args);
      return state.warningChoice;
    },
    async showInformationMessage(...args) {
      state.infos.push(args);
      return undefined;
    },
    async showErrorMessage(...args) {
      state.errors.push(args);
      return undefined;
    },
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    registerWebviewViewProvider(id, provider) {
      state.webviewProviders[id] = provider;
      return { dispose() {} };
    },
    createTreeView: () => ({ dispose() {} }),
  },
  commands: {
    async executeCommand(...args) {
      state.executed.push(args);
    },
    registerCommand(id, handler) {
      state.registered[id] = handler;
      return { dispose() {} };
    },
  },
};

const webdav = {
  createClient(url, credentials) {
    return {
      async getDirectoryContents(path) {
        state.listings.push({ url, credentials, path });
        if (state.listingFails) throw new Error('401 Unauthorized');
        return [];
      },
    };
  },
};

// The secret storage an ExtensionContext provides.
export const secrets = {
  get: async (key) => state.secrets.get(key),
  async store(key, value) {
    state.secrets.set(key, value);
  },
  async delete(key) {
    state.secrets.delete(key);
  },
};

const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'vscode') return vscode;
  if (request === 'webdav') return webdav;
  return originalLoad.call(this, request, ...rest);
};

// Loads a repository file, e.g. requireFromRepo('src/library.js').
const require = Module.createRequire(import.meta.url);
export const requireFromRepo = (relativePath) => require(new URL(`../../${relativePath}`, import.meta.url).pathname);
