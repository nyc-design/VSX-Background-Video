import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });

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
  entryPoints: ['src/pane.js'],
  outfile: 'dist/pane/pane.js',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'safari17',
  minify: true,
});
mkdirSync('dist/pane', { recursive: true });
cpSync('node_modules/@vscode/codicons/dist/codicon.css', 'dist/pane/codicon.css');
cpSync('node_modules/@vscode/codicons/dist/codicon.ttf', 'dist/pane/codicon.ttf');

// Runs in the workbench page. Splitting keeps the WebAssembly audio decoders in
// their own chunks, so a file only downloads the decoder its audio needs.
await esbuild.build({
  entryPoints: ['src/player.js'],
  outdir: 'dist/player',
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  target: 'safari17',
  minify: true,
  chunkNames: '[name]-[hash]',
});
