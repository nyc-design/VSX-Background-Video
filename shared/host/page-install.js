// Installs an extension's page script into an editor's app root, without the vscode API, so the same
// code runs at activation (workbench.js) and from the workspace's start-up before the editor starts
// (each extension's install-page.js). The editor serves files under its app root to the page, so each
// script lives next to workbench.html, whose CSP allows same-origin scripts. Each extension has its own
// folder and its own marked <script> block in workbench.html,
// e.g. folder 'background-video' with <!-- background-video-start --> … <!-- background-video-end -->.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { copyAtomically, listFiles, writeAtomically } = require('./files.js');

const workbenchDir = (appRoot) => path.join(appRoot, 'out', 'vs', 'code', 'browser', 'workbench');
// Lists what an installed folder holds, e.g. { build: '3f9c…', files: ['player.js', 'chunk-XIJOMZF5.js'] }.
const BUILD_FILE = '.build.json';
// Written to the extension's global storage by Remove from Editor, so neither the start-up install nor
// activation puts the page script back until the extension is used again.
const REMOVED_FILE = 'page-removed';
// Another editor process may rewrite workbench.html from an older read at the same moment, dropping
// this block, so the write is checked and repeated.
const WRITE_ATTEMPTS = 5;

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

// workbench.html with exactly one block for folder: an identical block stays where it is, so two
// extensions never move each other's blocks; a different one is replaced in place, or added before </html>.
function withBlock(html, folder, block) {
  const existing = html.match(blockPattern(folder)) ?? [];
  if (existing.length === 1 && existing[0] === block) return html;
  if (existing.length === 1) return html.replace(blockPattern(folder), () => block);
  if (!html.includes('</html>')) throw new Error('workbench.html has no </html> to add the script before');
  return html.replace(blockPattern(folder), '').replace('</html>', () => `${block}</html>`);
}

// Rewrites workbench.html with edit(html) until the result holds. Returns true when it changed.
function updateWorkbenchHtml(appRoot, edit) {
  const htmlFile = path.join(workbenchDir(appRoot), 'workbench.html');
  let changed = false;
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    const original = fs.readFileSync(htmlFile, 'utf8');
    const edited = edit(original);
    if (edited === original) return changed;
    writeAtomically(htmlFile, edited);
    changed = true;
  }
  throw new Error(`${htmlFile} kept changing while it was being updated`);
}

// Copies source (the built page script and its chunks) to the folder next to workbench.html and adds
// a <script> tag for entry. Returns true when workbench.html changed, which a page already open only
// picks up after a reload.
function installPageScript({ appRoot, source, folder, entry }) {
  const files = listFiles(source);
  const build = buildId(source, files);
  const target = path.join(workbenchDir(appRoot), folder);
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
  const scriptUrl = `{{WORKBENCH_WEB_BASE_URL}}/out/vs/code/browser/workbench/${folder}/${entry}?v=${build}`;
  const block = `<!-- ${folder}-start -->\n<script type="module" src="${scriptUrl}"></script>\n<!-- ${folder}-end -->\n`;
  return updateWorkbenchHtml(appRoot, (html) => withBlock(html, folder, block));
}

// Removes the <script> block and the given folders, e.g. ['background-images', 'background-images-cache'].
function uninstallPageScript({ appRoot, folder, folders = [folder] }) {
  updateWorkbenchHtml(appRoot, (html) => html.replace(blockPattern(folder), ''));
  for (const name of folders) fs.rmSync(path.join(workbenchDir(appRoot), name), { recursive: true, force: true });
}

// Whether Remove from Editor is in effect, given the extension's global storage folder.
const isRemoved = (storageDir) => fs.existsSync(path.join(storageDir, REMOVED_FILE));
function setRemoved(storageDir, removed) {
  const file = path.join(storageDir, REMOVED_FILE);
  if (!removed) return fs.rmSync(file, { force: true });
  fs.mkdirSync(storageDir, { recursive: true });
  fs.writeFileSync(file, '');
}

module.exports = { workbenchDir, installPageScript, uninstallPageScript, isRemoved, setRemoved };
