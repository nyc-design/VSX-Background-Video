// Builds every extension into extensions/<name>/dist. Each folder is then packaged on its own:
//   cd extensions/background-video && npx @vscode/vsce package --no-dependencies
import * as esbuild from 'esbuild';
import { cpSync, readFileSync, rmSync } from 'node:fs';

// The browser bundles: the side panes (webviews) and the workbench page scripts, which Safari runs.
const browser = { bundle: true, platform: 'browser', target: 'safari17', minify: true };

// page is the workbench page script, e.g. { entry: 'src/player.js', outdir: 'dist/player' }.
async function buildExtension(folder, page) {
  const at = (relative) => `extensions/${folder}/${relative}`;
  const { publisher, name } = JSON.parse(readFileSync(at('package.json'), 'utf8'));
  rmSync(at('dist'), { recursive: true, force: true });
  cpSync('LICENSE', at('LICENSE'));

  // Runs in the extension host. Dependencies (webdav, file-type) are bundled, because the VSIX ships without node_modules.
  await esbuild.build({
    entryPoints: [at('src/extension.js')],
    outfile: at('dist/extension.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['vscode'],
    target: 'node20',
  });

  // Runs in the side pane webview, with VS Code-styled web components (vscode-elements).
  await esbuild.build({ ...browser, entryPoints: [at('src/pane.js')], outfile: at('dist/pane/pane.js'), format: 'iife' });
  cpSync('node_modules/@vscode/codicons/dist/codicon.css', at('dist/pane/codicon.css'));
  cpSync('node_modules/@vscode/codicons/dist/codicon.ttf', at('dist/pane/codicon.ttf'));
  cpSync('shared/pane/base.css', at('dist/pane/base.css'));

  // Runs in the workbench page, plus any Worker scripts it starts (page.workers). Splitting keeps lazily
  // imported code (the video engine, mediabunny, each WebAssembly audio decoder) in its own chunks,
  // which load only when needed.
  await esbuild.build({
    ...browser,
    entryPoints: [at(page.entry), ...(page.workers ?? []).map(at)],
    outdir: at(page.outdir),
    splitting: true,
    format: 'esm',
    chunkNames: '[name]-[hash]',
    // mediabunny's decoder extensions import worker_threads only when running in Node.
    external: ['worker_threads'],
    define: { __EXTENSION_ID__: JSON.stringify(`${publisher}.${name}`) },
  });
}

await buildExtension('background-video', { entry: 'src/player.js', workers: ['src/engine-worker.js'], outdir: 'dist/player' });
await buildExtension('background-images', { entry: 'src/page.js', outdir: 'dist/page' });
await buildExtension('background-particles', { entry: 'src/page.js', workers: ['src/particles-worker.js'], outdir: 'dist/page' });
