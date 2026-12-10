// Checks, in a real code-server, that the page still has what the page scripts rely on. A code-server
// update that renames a part or a class fails here instead of silently leaving a background opaque.
// Run with `npm run test:code-server`; it is not a measure of video smoothness (see AGENTS.md).
import { expect, test } from '@playwright/test';
import { AREAS } from '../../extensions/background-images/src/common.js';
import { partSelector } from '../../shared/page/parts.js';
import { THEME_STYLE_TEXT, seeThroughRules } from '../../shared/page/see-through.js';
import { WORKBENCH_FOLDER } from '../../shared/pane/page-script.js';

// Selectors that match only in a state this check doesn't set up.
const NOT_SHOWN_HERE = [
  // No notification is open.
  '.monaco-workbench .notifications-center-header',
  '.monaco-workbench .notification-toast',
  // The window has focus.
  '.monaco-workbench .part.titlebar.inactive',
  // No text is being composed with an input method.
  '.monaco-workbench .monaco-editor .inputarea.ime-input',
];

test('the workbench has every element the page scripts select', async ({ page }) => {
  const response = await page.goto(`/?folder=${encodeURIComponent(process.cwd())}`);
  // The host adds its <script> block before this tag (shared/host/page-install.js).
  expect(await response.text()).toContain('</html>');
  await page.locator(partSelector('editor')).waitFor();

  // An open file and an open terminal, which the editor and terminal selectors need.
  await page.keyboard.press('Control+P');
  await page.keyboard.type('README.md');
  await page.getByRole('option', { name: /README\.md/ }).first().waitFor();
  await page.keyboard.press('Enter');
  await page.locator(`${partSelector('editor')} .monaco-editor .view-lines`).first().waitFor();
  await page.keyboard.press('Control+Backquote');
  await page.locator('.xterm .xterm-viewport').first().waitFor();

  // The pane finds workbench.js to place its own script beside it (shared/pane/page-script.js).
  const scriptPaths = await page.evaluate(() => [...document.scripts].map((script) => new URL(script.src || 'about:blank').pathname));
  expect(scriptPaths.filter((path) => path.endsWith(`${WORKBENCH_FOLDER}workbench.js`))).toHaveLength(1);

  // See-through reads the theme's variables from this <style>.
  const themeStyles = await page.evaluate((text) => [...document.querySelectorAll('style')].filter((style) => style.textContent.includes(text)).length, THEME_STYLE_TEXT);
  expect(themeStyles).toBeGreaterThan(0);

  // Every selector of the real see-through stylesheet for a full-window picture, with each kept strip color.
  const rules = seeThroughRules([], new Set(['fullscreen']), 'check', ['titleBar.activeBackground', 'titleBar.inactiveBackground', 'statusBar.background', 'activityBar.background']);
  const parts = Object.keys(AREAS).filter((area) => area !== 'fullscreen').map(partSelector);
  const unmatched = await page.evaluate(({ css, extra }) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    const selectors = [...sheet.cssRules].flatMap((rule) => rule.selectorText.split(',').map((selector) => selector.trim()));
    return [...new Set([...selectors, ...extra])].filter((selector) => !document.querySelector(selector));
  }, { css: rules, extra: parts });
  expect(unmatched.sort()).toEqual([...NOT_SHOWN_HERE].sort());
});
