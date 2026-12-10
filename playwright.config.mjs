import { defineConfig } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The check runs its own code-server with its own data, never one that is already running.
// CODE_SERVER names another binary, e.g. one unpacked from a release tarball.
const codeServer = process.env.CODE_SERVER ?? 'code-server';
const address = '127.0.0.1:13399';
const data = join(tmpdir(), 'background-view-code-server-check');

export default defineConfig({
  testDir: 'test/code-server',
  testMatch: '*.spec.mjs',
  use: { baseURL: `http://${address}`, browserName: 'chromium' },
  webServer: {
    command: `"${codeServer}" --auth none --bind-addr ${address} --user-data-dir "${join(data, 'user')}" --extensions-dir "${join(data, 'extensions')}" --disable-workspace-trust --disable-telemetry --disable-update-check`,
    url: `http://${address}/healthz`,
    reuseExistingServer: false,
  },
});
