// The Saved Images view: a native tree of the images in the shared saved/ folder (see store.js).
// Clicking one opens it in the editor; its context menu adds it to an area, renames or deletes it.
const vscode = require('vscode');
const { AREAS } = require('./common.js');

class SavedImagesView {
  // store is the shared Store; state() is the current state, for showing where each image is used.
  constructor(store, state) {
    this.store = store;
    this.state = state;
    this.changed = new vscode.EventEmitter();
    this.onDidChangeTreeData = this.changed.event;
  }

  refresh() {
    this.changed.fire(undefined);
  }

  getTreeItem(file) {
    const item = new vscode.TreeItem(file.name);
    const areas = Object.entries(this.state().areas)
      .filter(([, group]) => group.images.some((image) => image.saved === file.name))
      .map(([area]) => AREAS[area]);
    item.description = areas.join(', ');
    item.tooltip = `${file.name}\n${(file.size / 1e6).toFixed(1)} MB${areas.length ? `\nShown in: ${areas.join(', ')}` : ''}`;
    item.iconPath = new vscode.ThemeIcon('file-media');
    item.contextValue = 'saved';
    item.command = { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.file(this.store.savedPath(file.name))] };
    return item;
  }

  getChildren(file) {
    return file ? [] : this.store.savedFiles();
  }
}

module.exports = { SavedImagesView };
