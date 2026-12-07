import * as esbuild from 'esbuild';
import { cpSync, readFileSync, rmSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
const { publisher, name } = JSON.parse(readFileSync('package.json', 'utf8'));

// Both browser bundles: the side pane webview and the workbench page, which Safari runs.
const browser = { bundle: true, platform: 'browser', target: 'safari17', minify: true };

// Runs in the extension host. The webdav client is bundled, because the VSIX ships without node_modules.
await esbuild.build({
  entryPoints: ['src/extension.js'],
  outfile: 'dist/extension.js',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['vscode'],
  target: 'node20',
});

// Runs in the side pane webview, with VS Code-styled web components (vscode-elements).
await esbuild.build({
  ...browser,
  entryPoints: ['src/pane.js'],
  outfile: 'dist/pane/pane.js',
  format: 'iife',
});
cpSync('node_modules/@vscode/codicons/dist/codicon.css', 'dist/pane/codicon.css');
cpSync('node_modules/@vscode/codicons/dist/codicon.ttf', 'dist/pane/codicon.ttf');

// Runs in the workbench page. Splitting keeps the player engine, mediabunny and each
// WebAssembly audio decoder in their own chunks, which load only when a video needs them.
await esbuild.build({
  ...browser,
  entryPoints: ['src/player.js'],
  outdir: 'dist/player',
  splitting: true,
  format: 'esm',
  chunkNames: '[name]-[hash]',
  // mediabunny's decoder extensions import worker_threads only when running in Node.
  external: ['worker_threads'],
  define: { __EXTENSION_ID__: JSON.stringify(`${publisher}.${name}`) },
});
