// A workbench part's element, e.g. partSelector('sidebar') → '.monaco-workbench .part.sidebar'.
// Kept apart from areas.js, which needs a document, so the code-server check can import it in Node.
export const partSelector = (area) => `.monaco-workbench .part.${area}`;
