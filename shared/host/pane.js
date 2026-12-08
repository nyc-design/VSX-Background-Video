// Loads an extension's side pane (a webview view) from media/pane.html. The page's placeholders are
// filled with the webview's own URLs: {{cspSource}}, {{codicons}}, {{base}} (shared/pane/base.css,
// copied into dist/pane by build.mjs), {{style}} (media/pane.css) and {{script}} (dist/pane/pane.js).
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

function loadPane(context, webview) {
  const paneDir = vscode.Uri.joinPath(context.extensionUri, 'dist', 'pane');
  const mediaDir = vscode.Uri.joinPath(context.extensionUri, 'media');
  webview.options = { enableScripts: true, localResourceRoots: [paneDir, mediaDir] };
  const asset = (directory, name) => webview.asWebviewUri(vscode.Uri.joinPath(directory, name)).toString();
  webview.html = fs.readFileSync(path.join(context.extensionPath, 'media', 'pane.html'), 'utf8')
    .replaceAll('{{cspSource}}', webview.cspSource)
    .replace('{{codicons}}', asset(paneDir, 'codicon.css'))
    .replace('{{base}}', asset(paneDir, 'base.css'))
    .replace('{{style}}', asset(mediaDir, 'pane.css'))
    .replace('{{script}}', asset(paneDir, 'pane.js'));
}

module.exports = { loadPane };
