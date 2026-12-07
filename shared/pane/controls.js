// Helpers both side panes use for their vscode-elements controls.

// Writes a property only when it changes, so a repeated status doesn't restyle anything.
export const setIfChanged = (target, key, value) => {
  if (target[key] !== value) target[key] = value;
};

// VS Code has no slider widget; the track left of the thumb is drawn in the progress bar color through --fill.
export function paintSlider(input) {
  const fraction = (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min));
  const fill = `${(fraction * 100).toFixed(1)}%`;
  if (input.style.getPropertyValue('--fill') !== fill) input.style.setProperty('--fill', fill);
}

// Fills a select with [value, label] options, keeping it as it is when they haven't changed.
export function fillSelect(select, options) {
  const current = [...select.querySelectorAll('vscode-option')].map((option) => `${option.value}=${option.textContent}`);
  if (current.join('\n') === options.map(([value, text]) => `${value}=${text}`).join('\n')) return;
  select.replaceChildren(...options.map(([value, text]) => {
    const option = document.createElement('vscode-option');
    option.value = String(value);
    option.textContent = text;
    return option;
  }));
}
