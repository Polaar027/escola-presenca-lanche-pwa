import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from '@playwright/test';

export type ChromiumChannel = 'chrome' | 'msedge' | undefined;

export function resolveChromiumChannel(): ChromiumChannel {
  const envChannel = process.env.PLAYWRIGHT_CHANNEL;
  if (envChannel === 'chrome' || envChannel === 'msedge') {
    return envChannel;
  }
  if (envChannel === 'bundled') {
    return undefined;
  }

  try {
    const bundled = chromium.executablePath();
    if (bundled && fs.existsSync(bundled)) {
      return undefined;
    }
  } catch {
    // Fall back to system browser probing when Playwright-managed binary is absent.
  }

  const localAppData = process.env.LOCALAPPDATA ?? '';
  const chromeCandidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ...(localAppData
      ? [path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')]
      : []),
  ];
  if (chromeCandidates.some((candidate) => fs.existsSync(candidate))) {
    return 'chrome';
  }

  const edgeCandidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  if (edgeCandidates.some((candidate) => fs.existsSync(candidate))) {
    return 'msedge';
  }

  return undefined;
}

export async function rmDirSafe(dirPath: string): Promise<void> {
  if (!dirPath || !fs.existsSync(dirPath)) {
    return;
  }
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      fs.rmSync(dirPath, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
      return;
    } catch {
      await new Promise<void>((resolve) =>
        setTimeout(resolve, 150 * (attempt + 1)),
      );
    }
  }
}

export function toChromiumFlagPath(filePath: string): string {
  return path.resolve(filePath).replace(/\\/g, '/');
}

export interface CameraContextOptions {
  y4mPath?: string;
  denyPermission?: boolean;
  noCamera?: boolean;
  userDataDir?: string;
  cleanupUserDataDir?: boolean;
  baseURL?: string;
  viewport?: { width: number; height: number };
  locale?: string;
  timezoneId?: string;
  headless?: boolean;
}

export interface CameraContextHandle {
  context: BrowserContext;
  page: Page;
  userDataDir: string;
  cleanup: () => Promise<void>;
}

export async function launchCameraContext(
  options: CameraContextOptions = {},
): Promise<CameraContextHandle> {
  const baseURL = options.baseURL ?? 'http://localhost:4173';
  const ownsTempDir = !options.userDataDir;

  const args: string[] = ['--no-sandbox', '--disable-setuid-sandbox'];
  if (process.env.PW_DISABLE_SWIFTSHADER !== '1') {
    args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader');
  }

  if (options.denyPermission) {
    args.push('--deny-permission-prompts');
    args.push('--use-fake-device-for-media-stream');
  } else if (options.noCamera) {
    args.push('--use-fake-ui-for-media-stream');
  } else {
    args.push('--use-fake-ui-for-media-stream');
    args.push('--use-fake-device-for-media-stream');
    if (options.y4mPath) {
      const resolvedY4m = path.resolve(options.y4mPath);
      if (!fs.existsSync(resolvedY4m)) {
        throw new Error(`Fake camera .y4m fixture not found: ${resolvedY4m}`);
      }
      args.push(
        `--use-file-for-fake-video-capture=${toChromiumFlagPath(resolvedY4m)}`,
      );
    }
  }

  const userDataDir =
    options.userDataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'pw-cam-'));
  fs.mkdirSync(userDataDir, { recursive: true });
  const shouldCleanupDir = options.cleanupUserDataDir ?? ownsTempDir;

  const channel = resolveChromiumChannel();
  let context: BrowserContext;
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      ...(channel ? { channel } : {}),
      chromiumSandbox: false,
      headless: options.headless ?? true,
      baseURL,
      viewport: options.viewport ?? { width: 1280, height: 800 },
      locale: options.locale ?? 'pt-BR',
      timezoneId: options.timezoneId ?? 'America/Sao_Paulo',
      serviceWorkers: 'allow',
      ...(options.denyPermission ? {} : { permissions: ['camera'] }),
      args,
    });
  } catch (err) {
    if (shouldCleanupDir) {
      await rmDirSafe(userDataDir);
    }
    throw err;
  }

  const cleanup = async (): Promise<void> => {
    try {
      await context.close();
    } finally {
      if (shouldCleanupDir) {
        await rmDirSafe(userDataDir);
      }
    }
  };

  try {
    if (options.denyPermission) {
      await context.clearPermissions();
    }

    if (options.noCamera) {
      await context.addInitScript(() => {
        const rejectNotFound = (): Promise<MediaStream> =>
          Promise.reject(
            new DOMException('Requested device not found', 'NotFoundError'),
          );
        if (navigator.mediaDevices) {
          navigator.mediaDevices.getUserMedia = rejectNotFound;
          navigator.mediaDevices.enumerateDevices = async (): Promise<
            MediaDeviceInfo[]
          > => [];
        } else {
          Object.defineProperty(navigator, 'mediaDevices', {
            configurable: true,
            writable: true,
            value: {
              getUserMedia: rejectNotFound,
              enumerateDevices: async (): Promise<MediaDeviceInfo[]> => [],
            },
          });
        }
      });
    }

    const page = context.pages()[0] ?? (await context.newPage());

    return { context, page, userDataDir, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
