// Builds both extensions into extensions/<name>/dist. Each folder is then packaged on its own:
//   cd extensions/background-video && npx @vscode/vsce package --no-dependencies
import * as esbuild from 'esbuild';
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

// Both browser bundles: the side panes (webviews) and the workbench page scripts, which Safari runs.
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
  // imported code (the video engine, mediabunny and each WebAssembly audio decoder) in its own chunks,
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
  // Prebuilt third-party files a page engine loads by URL (e.g. a worker script and its .wasm).
  if (existsSync(at('vendor'))) cpSync(at('vendor'), at(`${page.outdir}/vendor`), { recursive: true });
}

// libmedia's prebuilt ESM loads its chunks and workers relative to its own URL, so it is copied
// unbundled. Its MSE codec string uses "flac" and "opus", which Safari's MediaSource rejects (it
// accepts only "fLaC" and "Opus"; Linux WebKit and Chrome accept the lowercase ones), so those files
// fell back to decoding in wasm. The one template that builds the MSE string is patched to use the
// spelling this browser's MediaSource accepts; WebCodecs' strings, which must stay lowercase, are not.
function vendorLibmedia(target) {
  cpSync('node_modules/@libmedia/avplayer/dist/esm', target, { recursive: true });
  cpSync('node_modules/@libmedia/avplayer/COPYING.LGPLv3', `${target}/COPYING.LGPLv3`);
  const file = `${target}/avplayer.js`;
  const source = readFileSync(file, 'utf8');
  const pattern = /`audio\/mp4; codecs="\$\{(\(0,\w+\.\w+\)\(\w+\))\}"`/g;
  if ((source.match(pattern) ?? []).length !== 1) throw new Error('libmedia: the MSE audio codec template moved; update vendorLibmedia in build.mjs');
  const pickSpelling = '(codec=>{const other={flac:"fLaC",opus:"Opus"}[codec],source=globalThis.MediaSource??globalThis.ManagedMediaSource;'
    + 'return other&&source&&!source.isTypeSupported(`audio/mp4; codecs="${codec}"`)&&source.isTypeSupported(`audio/mp4; codecs="${other}"`)?other:codec})';
  writeFileSync(file, source.replace(pattern, (match, codec) => `\`audio/mp4; codecs="\${${pickSpelling}(${codec})}"\``));
}

await buildExtension('background-video', { entry: 'src/player.js', workers: ['src/engine-worker.js'], outdir: 'dist/player' });
vendorLibmedia('extensions/background-video/dist/player/vendor/libmedia');
await buildExtension('background-images', { entry: 'src/page.js', outdir: 'dist/page' });
