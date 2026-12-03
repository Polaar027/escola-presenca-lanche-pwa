import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { resolveChromiumChannel } from './tests/e2e/helpers/camera-context';

const channel = resolveChromiumChannel();
const previewCommand =
  process.platform === 'win32'
    ? 'npx.cmd vite preview --host --port 4173 --strictPort'
    : 'npx vite preview --host --port 4173 --strictPort';

const baseLaunchArgs: string[] = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  ...(process.env.PW_DISABLE_SWIFTSHADER === '1'
    ? []
    : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']),
];

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
  ],
  outputDir: path.resolve(process.cwd(), 'test-results'),
  webServer: {
    command: previewCommand,
    url: 'http://localhost:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
  use: {
    baseURL: 'http://localhost:4173',
    headless: true,
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    permissions: ['camera'],
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        ...(channel ? { channel } : {}),
        launchOptions: {
          chromiumSandbox: false,
          args: baseLaunchArgs,
        },
      },
    },
  ],
});
