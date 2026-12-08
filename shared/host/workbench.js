// Installs an extension's page script into the editor. The editor serves files under its app root
// to the page, so each script lives next to workbench.html, whose CSP allows same-origin scripts.
// Each extension has its own folder and its own marked <script> block in workbench.html,
// e.g. folder 'background-video' with <!-- background-video-start --> … <!-- background-video-end -->.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { copyAtomically, listFiles, writeAtomically } = require('./files.js');

const workbenchDir = () => path.join(vscode.env.appRoot, 'out', 'vs', 'code', 'browser', 'workbench');
// Lists what an installed folder holds, e.g. { build: '3f9c…', files: ['player.js', 'chunk-XIJOMZF5.js'] }.
const BUILD_FILE = '.build.json';

// A hash of the built files. The version alone misses a rebuild that keeps it, and then the
// old files stay installed and the browser keeps serving its cached script.
function buildId(directory, files) {
  const hash = crypto.createHash('sha256');
  for (const name of files) hash.update(name).update('\0').update(fs.readFileSync(path.join(directory, name))).update('\0');
  return hash.digest('hex').slice(0, 16);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

const blockPattern = (folder) => new RegExp(`<!-- ${folder}-start -->[\\s\\S]*?<!-- ${folder}-end -->\\n?`, 'g');

// Copies source (the built page script and its chunks) to the folder next to workbench.html and adds
// a <script> tag for entry. Returns true when workbench.html changed, which takes a window reload to apply.
function installPageScript({ source, folder, entry }) {
  const files = listFiles(source);
  const build = buildId(source, files);
  const target = path.join(workbenchDir(), folder);
  const buildFile = path.join(target, BUILD_FILE);
  const installed = readJson(buildFile);
  if (installed?.build !== build) {
    for (const name of files) copyAtomically(path.join(source, name), path.join(target, name));
    // A window that hasn't reloaded still runs the previous build and imports some of its chunks
    // only when it needs them (an AC-3 decoder, say), so that build's files stay one more round.
    const keep = new Set([...files, ...(installed?.files ?? []), BUILD_FILE]);
    for (const name of listFiles(target)) {
      if (!keep.has(name) && !name.endsWith('.tmp')) fs.rmSync(path.join(target, name), { force: true });
    }
    writeAtomically(buildFile, JSON.stringify({ build, files }));
  }

  const htmlFile = path.join(workbenchDir(), 'workbench.html');
  const original = fs.readFileSync(htmlFile, 'utf8');
  if (!original.includes('</html>')) throw new Error(`${htmlFile} has no </html> to add the script before`);
  const scriptUrl = `{{WORKBENCH_WEB_BASE_URL}}/out/vs/code/browser/workbench/${folder}/${entry}?v=${build}`;
  const patched = original
    .replace(blockPattern(folder), '')
    .replace('</html>', `<!-- ${folder}-start -->\n<script type="module" src="${scriptUrl}"></script>\n<!-- ${folder}-end -->\n</html>`);
  if (patched === original) return false;
  writeAtomically(htmlFile, patched);
  return true;
}

// Removes the <script> block and the given folders, e.g. ['background-images', 'background-images-cache'].
function uninstallPageScript(folder, folders = [folder]) {
  const htmlFile = path.join(workbenchDir(), 'workbench.html');
  const original = fs.readFileSync(htmlFile, 'utf8');
  const cleaned = original.replace(blockPattern(folder), '');
  if (cleaned !== original) writeAtomically(htmlFile, cleaned);
  for (const name of folders) fs.rmSync(path.join(workbenchDir(), name), { recursive: true, force: true });
}

// Installs the page script and offers a reload when workbench.html changed. name is shown, e.g. 'Background Video'.
function installAndOfferReload(name, options) {
  let changed = false;
  try {
    changed = installPageScript(options);
  } catch (error) {
    vscode.window.showErrorMessage(`${name} could not install its page script into ${workbenchDir()}: ${error.message}`);
    return;
  }
  if (changed) {
    vscode.window.showInformationMessage(`${name} was added to the editor. Reload to start it.`, 'Reload').then((choice) => {
      if (choice) vscode.commands.executeCommand('workbench.action.reloadWindow');
    });
  }
}

// Shows failures instead of dropping them. For example, VS Code refuses every settings
// write while settings.json has a syntax error, and then a command would do nothing.
async function reportErrors(name, action) {
  try {
    return await action();
  } catch (error) {
    console.error(`${name}:`, error);
    vscode.window.showErrorMessage(`${name}: ${error?.message ?? error}`);
    return undefined;
  }
}

module.exports = { workbenchDir, installPageScript, uninstallPageScript, installAndOfferReload, reportErrors };
