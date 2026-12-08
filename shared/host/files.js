// File writes that a reader never sees half-done: the editor's page loading a script or image from the
// app root, or another workspace reading Background Images' state.json. Each write goes to a temporary
// file first and is then renamed into place.
const fs = require('node:fs');
const path = require('node:path');

// mode sets the file's permissions, e.g. 0o600 for a file holding passwords.
function writeAtomically(file, content, mode) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, content, mode === undefined ? undefined : { mode });
  if (mode !== undefined) fs.chmodSync(temporary, mode);
  fs.renameSync(temporary, file);
}

function copyAtomically(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const temporary = `${to}.${process.pid}.tmp`;
  fs.copyFileSync(from, temporary);
  fs.renameSync(temporary, to);
}

// Relative paths of the files under directory, sorted, e.g. ['chunk-XIJOMZF5.js', 'player.js'].
function listFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath ?? entry.path, entry.name)))
    .sort();
}

module.exports = { writeAtomically, copyAtomically, listFiles };
