import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from '@playwright/test';
import {
  resolveChromiumChannel,
  rmDirSafe,
  toChromiumFlagPath,
} from './camera-context';

export interface OfflineReadyContextOptions {
  baseURL?: string;
  viewport?: { width: number; height: number };
  locale?: string;
  timezoneId?: string;
  headless?: boolean;
  goOffline?: boolean;
  waitForModelsCached?: boolean;
  swTimeoutMs?: number;
  y4mPath?: string;
  cleanupUserDataDir?: boolean;
}

export interface OfflineReadyContextHandle {
  context: BrowserContext;
  page: Page;
  userDataDir: string;
  serviceWorkerUrl: string;
  cleanup: () => Promise<void>;
}

export async function goOfflineAndReload(
  context: BrowserContext,
  page: Page,
): Promise<void> {
  await context.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
}

export async function goOnlineAndReload(
  context: BrowserContext,
  page: Page,
): Promise<void> {
  await context.setOffline(false);
  await page.reload({ waitUntil: 'domcontentloaded' });
}

export async function launchOfflineReadyContext(
  userDataDir?: string,
  options: OfflineReadyContextOptions = {},
): Promise<OfflineReadyContextHandle> {
  const baseURL = options.baseURL ?? 'http://localhost:4173';
  const swTimeoutMs = options.swTimeoutMs ?? 30_000;
  const ownsTempDir = !userDataDir;
  const resolvedDir =
    userDataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'pw-pwa-'));
  fs.mkdirSync(resolvedDir, { recursive: true });
  const shouldCleanupDir = options.cleanupUserDataDir ?? ownsTempDir;

  const args: string[] = [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
  ];
  if (process.env.PW_DISABLE_SWIFTSHADER !== '1') {
    args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader');
  }

  if (options.y4mPath) {
    const resolvedY4m = path.resolve(options.y4mPath);
    if (!fs.existsSync(resolvedY4m)) {
      throw new Error(`Fake camera .y4m fixture not found: ${resolvedY4m}`);
    }
    args.push(
      `--use-file-for-fake-video-capture=${toChromiumFlagPath(resolvedY4m)}`,
    );
  }

  const channel = resolveChromiumChannel();
  const context = await chromium.launchPersistentContext(resolvedDir, {
    ...(channel ? { channel } : {}),
    headless: options.headless ?? true,
    baseURL,
    viewport: options.viewport ?? { width: 1280, height: 800 },
    locale: options.locale ?? 'pt-BR',
    timezoneId: options.timezoneId ?? 'America/Sao_Paulo',
    serviceWorkers: 'allow',
    permissions: ['camera'],
    args,
  });

  const page = context.pages()[0] ?? (await context.newPage());

  const cleanup = async (): Promise<void> => {
    try {
      await context.close();
    } finally {
      if (shouldCleanupDir) {
        await rmDirSafe(resolvedDir);
      }
    }
  };

  try {
    const existingSw = context.serviceWorkers()[0];
    const swPromise = existingSw
      ? Promise.resolve(existingSw)
      : context.waitForEvent('serviceworker', { timeout: swTimeoutMs });
    // Prevent UnhandledPromiseRejection if page.goto throws before await swPromise
    // and cleanup() subsequently closes the context.
    void swPromise.catch(() => undefined);

    await page.goto('/', { waitUntil: 'load', timeout: swTimeoutMs });
    const worker = await swPromise;
    const serviceWorkerUrl = worker.url();

    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      const active = reg.active;
      if (!active) {
        throw new Error('Service Worker ready without active worker');
      }
      if (active.state !== 'activated') {
        await new Promise<void>((resolve) => {
          const onChange = (): void => {
            if (active.state === 'activated') {
              active.removeEventListener('statechange', onChange);
              resolve();
            }
          };
          active.addEventListener('statechange', onChange);
          if (active.state === 'activated') {
            active.removeEventListener('statechange', onChange);
            resolve();
          }
        });
      }
    });

    const hasController = await page.evaluate(
      () => navigator.serviceWorker.controller !== null,
    );
    if (!hasController) {
      await page.reload({ waitUntil: 'load', timeout: swTimeoutMs });
      await page.waitForFunction(
        () => navigator.serviceWorker.controller !== null,
        undefined,
        { timeout: 10_000 },
      );
    }

    if (options.waitForModelsCached !== false) {
      await page.waitForFunction(
        async () => {
          const cacheNames = await caches.keys();
          if (cacheNames.length === 0) {
            return false;
          }
          const allUrls: string[] = [];
          for (const name of cacheNames) {
            const cache = await caches.open(name);
            const requests = await cache.keys();
            for (const req of requests) {
              allUrls.push(req.url);
            }
          }
          const pathnames: string[] = [];
          for (const u of allUrls) {
            try {
              pathnames.push(new URL(u).pathname);
            } catch {
              // Ignore malformed cache keys
            }
          }
          // Parse URL pathname so Workbox '?__WB_REVISION__=<hash>' query suffixes match cleanly.
          const hasShell = pathnames.some(
            (pathname) => pathname === '/' || pathname.endsWith('/index.html'),
          );
          const hasModels =
            pathnames.some((pathname) =>
              pathname.includes('tiny_face_detector_model.bin'),
            ) &&
            pathnames.some((pathname) =>
              pathname.includes('face_landmark_68_tiny_model.bin'),
            ) &&
            pathnames.some((pathname) =>
              pathname.includes('face_recognition_model.bin'),
            );
          return hasShell && hasModels;
        },
        undefined,
        { timeout: swTimeoutMs },
      );
    }

    if (options.goOffline !== false) {
      await goOfflineAndReload(context, page);
    }

    return {
      context,
      page,
      userDataDir: resolvedDir,
      serviceWorkerUrl,
      cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
