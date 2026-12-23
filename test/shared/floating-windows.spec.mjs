// Runs the real floating-window code in Chromium against popups opened the way the workbench opens a
// floating editor window: a blank popup that refuses to create elements, then gets a plain <div>, which
// only afterwards takes the workbench's classes.
import { expect, test } from '@playwright/test';
import { build } from 'esbuild';

test.beforeEach(async ({ page }) => {
  const bundle = await build({ entryPoints: ['shared/page/floating-windows.js'], bundle: true, format: 'iife', globalName: 'floatingModule', write: false });
  // Any page of the server gives the popups its origin, as in code-server.
  await page.goto('/healthz');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(() => {
    window.mounted = [];
    window.removed = 0;
    // What a page script does with a floating window: adds a layer made by this page's document.
    window.mountLayer = (floating) => {
      const layer = document.createElement('div');
      layer.id = 'layer';
      floating.document.body.append(layer);
      window.mounted.push(floating);
      return () => {
        window.removed += 1;
        layer.remove();
      };
    };
    // Opens a popup as the workbench does, and returns it.
    window.openFloating = async () => {
      const popup = window.open('about:blank', undefined, 'popup=yes,width=400,height=300');
      popup.document.createElement = () => { throw new Error('Not allowed to create elements in child window JavaScript context.'); };
      await new Promise((resolve) => setTimeout(resolve, 50));
      const container = document.createElement('div');
      popup.document.body.append(container);
      container.className = 'monaco-workbench';
      await new Promise((resolve) => setTimeout(resolve, 50));
      return popup;
    };
  });
});

test('a floating window gets its layer once its workbench is there, and loses it when it closes', async ({ page, context }) => {
  const result = await page.evaluate(async () => {
    window.floatingModule.watchFloatingWindows().onOpen(window.mountLayer);
    const popup = await window.openFloating();
    const second = await window.openFloating();
    const layers = [popup, second].map((floating) => floating.document.querySelectorAll('#layer').length);
    popup.close();
    await new Promise((resolve) => setTimeout(resolve, 300));
    return { layers, mounted: window.mounted.length, removed: window.removed, secondStillHasLayer: second.document.querySelectorAll('#layer').length };
  });
  expect(result).toEqual({ layers: [1, 1], mounted: 2, removed: 1, secondStillHasLayer: 1 });
  expect(context.pages().length).toBe(2);
});

test('a page script that starts late still draws in the floating windows already open', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const floatingWindows = window.floatingModule.watchFloatingWindows();
    const popup = await window.openFloating();
    const before = popup.document.querySelectorAll('#layer').length;
    floatingWindows.onOpen(window.mountLayer);
    return { before, after: popup.document.querySelectorAll('#layer').length };
  });
  expect(result).toEqual({ before: 0, after: 1 });
});

test('open passes its call through, and a popup that isn\'t a floating window is left alone', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const calls = [];
    const original = window.open;
    window.open = function (...parameters) {
      calls.push(parameters);
      return Reflect.apply(original, this, parameters);
    };
    window.floatingModule.watchFloatingWindows().onOpen(window.mountLayer);
    const blank = window.open('about:blank', undefined, 'popup=yes,width=300,height=200');
    const other = window.open('/healthz', undefined, 'popup=yes,width=300,height=200');
    await new Promise((resolve) => setTimeout(resolve, 500));
    return { calls: calls.length, features: calls[0][2], returned: blank.closed === false && other.closed === false, mounted: window.mounted.length, blankChildren: blank.document.body.children.length };
  });
  expect(result).toEqual({ calls: 2, features: 'popup=yes,width=300,height=200', returned: true, mounted: 0, blankChildren: 0 });
});
