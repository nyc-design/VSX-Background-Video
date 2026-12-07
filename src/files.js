// File writes into the editor's app root, which every window's page reads from. Each write goes to a
// temporary file first, so a page never loads a half-written file.
const fs = require('node:fs');
const path = require('node:path');

function writeAtomically(file, content) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, content);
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
