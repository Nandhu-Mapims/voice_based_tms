// Browser tests (plan Phase 10): the real client (Vite) and API against a throwaway MongoDB
// database, with a stand-in for Sarvam. Chromium gets a fake microphone, so recording works
// without hardware or a permission prompt.
//
//   E2E_MONGO_URI=mongodb://127.0.0.1:27017/vts_e2e npm run e2e
//
// E2E_CHANNEL=msedge (or chrome) uses an installed browser instead of Playwright's Chromium.
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import {
  API_PORT,
  APP_PORT,
  APP_URL,
  assertThrowaway,
  DEFAULT_PASSWORD,
  MONGO_URI,
  SARVAM_PORT,
  SARVAM_URL,
} from './support/env.js';

assertThrowaway(MONGO_URI);
const here = fileURLToPath(new URL('.', import.meta.url));
const client = fileURLToPath(new URL('../client/', import.meta.url));
const inherit = { ...process.env };

export default defineConfig({
  testDir: 'tests',
  // One shared database and one stand-in: tests run one at a time, in file order.
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { outputFolder: 'report', open: 'never' }]],
  outputDir: 'results',
  globalSetup: './support/global-setup.js',
  use: {
    baseURL: APP_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    channel: process.env.E2E_CHANNEL || undefined,
    launchOptions: {
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    },
  },
  projects: [
    // Ward staff mostly use phones; staff work is checked on a desktop inside the tests.
    { name: 'phone', use: { ...devices['Pixel 7'] } },
  ],
  webServer: [
    {
      command: 'node support/sarvam-stub.mjs',
      url: `${SARVAM_URL}/health`,
      cwd: here,
      reuseExistingServer: false,
    },
    {
      // From the e2e folder, so a developer's server/.env is not read.
      command: 'node ../server/src/index.js',
      url: `http://localhost:${API_PORT}/health/ready`,
      cwd: here,
      reuseExistingServer: false,
      env: {
        ...inherit,
        NODE_ENV: 'development',
        LOG_LEVEL: 'warn',
        PORT: String(API_PORT),
        MONGO_URI,
        MONGO_AUTO_INDEX: 'false',
        JWT_SECRET: 'e2e-only-signing-key-not-a-secret-0000000000',
        SARVAM_API_KEY: 'e2e',
        SARVAM_URL: `http://localhost:${SARVAM_PORT}/speech-to-text`,
        SARVAM_MAX_ATTEMPTS: '1',
        RATE_LIMIT_MAX: '100000',
        ADMIN_MFA_REQUIRED: 'false',
        DEFAULT_PASSWORD,
      },
    },
    {
      command: `npx vite --port ${APP_PORT} --strictPort`,
      url: APP_URL,
      cwd: client,
      reuseExistingServer: false,
      env: { ...inherit, VITE_PROXY_TARGET: `http://localhost:${API_PORT}` },
    },
  ],
});
