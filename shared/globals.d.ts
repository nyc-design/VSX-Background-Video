// Names the browser bundles get from outside the sources, declared for the type check.

// esbuild replaces this with the extension's id, e.g. 'nyc-design.background-video' (build.mjs).
declare const __EXTENSION_ID__: string;

// VS Code gives each webview this function.
declare function acquireVsCodeApi(): { postMessage(message: unknown): void; getState(): any; setState(state: unknown): void };
