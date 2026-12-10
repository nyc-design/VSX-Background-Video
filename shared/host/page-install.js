// Installs an extension's page script into an editor's app root. workbench.js wraps it with the vscode
// API; it stays free of that API so the tests can run it. The editor serves files under its app root to
// the page, so each script lives next to workbench.html, whose CSP allows same-origin scripts. Each
// extension has its own folder and its own marked <script> block in workbench.html,
// e.g. folder 'background-video' with <!-- background-video-start --> … <!-- background-video-end -->.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { copyAtomically, listFiles, writeAtomically } = require('./files.js');

// workbench.html's folder under the app root, as path parts. code-server and VS Code Web serve the
// browser one; VS Code desktop loads the electron one (electron-sandbox before 1.94).
const WORKBENCH_FOLDERS = ['browser', 'electron-browser', 'electron-sandbox'].map((kind) => ['out', 'vs', 'code', kind, 'workbench']);
// The first of those folders that holds a workbench.html. A missing app root gives the browser one,
// so the error names the usual path.
function workbenchParts(appRoot) {
  return WORKBENCH_FOLDERS.find((parts) => fs.existsSync(path.join(appRoot, ...parts, 'workbench.html'))) ?? WORKBENCH_FOLDERS[0];
}
const workbenchDir = (appRoot) => path.join(appRoot, ...workbenchParts(appRoot));
// The address workbench.html loads a script from, e.g. scriptPath 'background-video/player.js?v=3f9c…'.
// A server fills in {{WORKBENCH_WEB_BASE_URL}}, because it serves workbench.html at another path than its
// files. The desktop app loads workbench.html as a file, so the script is found beside it.
function scriptAddress(appRoot, scriptPath) {
  const parts = workbenchParts(appRoot);
  return parts === WORKBENCH_FOLDERS[0] ? `{{WORKBENCH_WEB_BASE_URL}}/${parts.join('/')}/${scriptPath}` : `./${scriptPath}`;
}
// Lists what an installed folder holds, e.g. { build: '3f9c…', files: ['player.js', 'chunk-XIJOMZF5.js'] }.
const BUILD_FILE = '.build.json';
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

// The desktop app's workbench.html lists, in its Content Security Policy, the Trusted Types policies
// a script in the page may create, and takes a Worker's URL only from one of them. Adds name to that
// list (wanted) or takes it out. code-server and VS Code Web have no such list, and nothing changes.
const POLICY_LIST = /(\btrusted-types)(\s[^;]*?)(\s*;)/;
function withTrustedTypesPolicy(html, name, wanted) {
  if (!name) return html;
  return html.replace(POLICY_LIST, (all, directive, names, end) => {
    if (names.split(/\s+/).includes(name) === wanted) return all;
    return wanted ? `${directive}${names}\n\t\t\t\t\t${name}${end}` : `${directive}${names.replace(new RegExp(`\\s+${name}(?=\\s|$)`), '')}${end}`;
  });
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
// a <script> tag for entry, which the editor's next page load runs. Returns { changed, path }: changed is
// true when workbench.html changed, and path is the script's address relative to workbench.html's folder,
// e.g. 'background-video/player.js?v=3f9c…', which the pane uses to add the script to the open page.
// trustedTypesPolicy, e.g. 'backgroundVideo', is a policy the script creates (see withTrustedTypesPolicy).
function installPageScript({ appRoot, source, folder, entry, trustedTypesPolicy }) {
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
  const scriptPath = `${folder}/${entry}?v=${build}`;
  const block = `<!-- ${folder}-start -->\n<script type="module" src="${scriptAddress(appRoot, scriptPath)}"></script>\n<!-- ${folder}-end -->\n`;
  return { changed: updateWorkbenchHtml(appRoot, (html) => withTrustedTypesPolicy(withBlock(html, folder, block), trustedTypesPolicy, true)), path: scriptPath };
}

// Removes the <script> block and the given folders, e.g. ['background-images', 'background-images-cache'].
function uninstallPageScript({ appRoot, folder, folders = [folder], trustedTypesPolicy }) {
  updateWorkbenchHtml(appRoot, (html) => withTrustedTypesPolicy(html.replace(blockPattern(folder), ''), trustedTypesPolicy, false));
  for (const name of folders) fs.rmSync(path.join(workbenchDir(appRoot), name), { recursive: true, force: true });
}

module.exports = { workbenchDir, installPageScript, uninstallPageScript };
