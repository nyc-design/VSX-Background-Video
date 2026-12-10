// Temporary measurement, not committed: switches the theme with the picker in an isolated code-server copy.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const app = '/tmp/bvprobe/cs';
const root = fs.mkdtempSync('/tmp/bvprobe/theme-');
const extensions = path.join(root, 'extensions');
fs.mkdirSync(extensions);
fs.symlinkSync(path.join(process.cwd(), 'extensions', 'background-images'), path.join(extensions, 'nyc-design.background-images'));
fs.cpSync(fs.realpathSync(process.env.THEMES), path.join(extensions, 'nyc-design.neils-themes'), { recursive: true });
const user = path.join(root, 'user', 'User');
const storage = path.join(user, 'globalStorage', 'nyc-design.background-images');
fs.mkdirSync(path.join(storage, 'saved'), { recursive: true });
fs.writeFileSync(path.join(storage, 'saved', 'dot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
fs.writeFileSync(path.join(storage, 'state.json'), JSON.stringify({ areas: { fullscreen: { images: [{ saved: 'dot.png' }] } } }));
const settingsFile = path.join(user, 'settings.json');
fs.writeFileSync(settingsFile, JSON.stringify({ 'workbench.colorTheme': 'Default Dark Modern' }));
const folder = path.join(root, 'folder');
fs.mkdirSync(folder);
const server = spawn(path.join(app, 'lib', 'node'), [app, '--auth', 'none', '--bind-addr', '127.0.0.1:13394', '--user-data-dir', path.join(root, 'user'), '--extensions-dir', extensions, '--disable-workspace-trust', '--disable-telemetry', '--disable-update-check'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const settings = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
const out = {};
try {
  for (let attempt = 0; attempt < 120; attempt += 1) { try { if ((await fetch('http://127.0.0.1:13394/healthz')).ok) break; } catch { /* not up yet */ } await sleep(250); }
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.goto(`http://127.0.0.1:13394/?folder=${folder}`);
  await page.locator('.monaco-workbench .part.editor').waitFor({ timeout: 60000 });
  await sleep(8000);
  out.before = settings()['workbench.colorCustomizations'];
  for (const theme of ['Solarized Moon', 'Lunar Dark']) {
    await page.keyboard.press('Control+K');
    await page.keyboard.press('Control+T');
    await sleep(1500);
    await page.keyboard.type(theme, { delay: 60 });
    await sleep(2000);
    await page.keyboard.press('Enter');
    await sleep(4000);
    out[theme] = { theme: settings()['workbench.colorTheme'], colors: settings()['workbench.colorCustomizations'] };
  }
  await browser.close();
} catch (error) {
  out.error = String(error.stack ?? error);
} finally {
  server.kill();
  console.log(JSON.stringify(out));
  fs.rmSync(root, { recursive: true, force: true });
}
