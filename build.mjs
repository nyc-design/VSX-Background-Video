import * as esbuild from 'esbuild';
import { rmSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });

// Runs in the extension host.
await esbuild.build({
  entryPoints: ['src/extension.js'],
  outfile: 'dist/extension.js',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['vscode'],
  target: 'node20',
});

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
