import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test, type Page } from '@playwright/test';
import { resolveChromiumChannel, rmDirSafe } from '../helpers/camera-context';
import {
  VIEWPORTS,
  assertMinTouchTarget,
  assertNoHorizontalOverflow,
} from '../helpers/mobile-ergonomics';
import {
  goOnlineAndReload,
  launchOfflineReadyContext,
} from '../helpers/pwa-offline';
import {
  ROUTES,
  TEST_IDS,
  assertNoAuthPrompt,
  navigateOpenRoute,
  type AppRoute,
} from '../helpers/school-ui';

const PROJECT_ROOT = process.cwd();
const DIST_DIR = path.join(PROJECT_ROOT, 'dist');
const PUBLIC_MODELS_DIR = path.join(PROJECT_ROOT, 'public', 'models');

const REQUIRED_MODELS = [
  'tiny_face_detector_model-weights_manifest.json',
  'tiny_face_detector_model.bin',
  'face_landmark_68_tiny_model-weights_manifest.json',
  'face_landmark_68_tiny_model.bin',
  'face_recognition_model-weights_manifest.json',
  'face_recognition_model.bin',
] as const;

const OPERATIONAL_ROUTES: readonly AppRoute[] = [
  ROUTES.portaria,
  ROUTES.refeitorio,
  ROUTES.cozinha,
  ROUTES.alunos,
  ROUTES.dados,
];

const NAV_TEST_IDS = [
  TEST_IDS.NAV_PORTARIA,
  TEST_IDS.NAV_REFEITORIO,
  TEST_IDS.NAV_COZINHA,
  TEST_IDS.NAV_ALUNOS,
  TEST_IDS.NAV_DADOS,
] as const;

interface ParsedNetlifyToml {
  build: Record<string, string | number | boolean>;
  redirects: Array<Record<string, string | number | boolean>>;
  headers: Array<{
    for?: string;
    values: Record<string, string | number | boolean>;
  }>;
}

function stripTomlComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && line[i - 1] !== '\\') {
      inDouble = !inDouble;
    } else if (ch === '#' && !inSingle && !inDouble) {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTomlValue(raw: string): string | number | boolean {
  const val = raw.trim();
  if (
    (val.startsWith('"') && val.endsWith('"')) ||
    (val.startsWith("'") && val.endsWith("'"))
  ) {
    return val.slice(1, -1);
  }
  if (val === 'true') return true;
  if (val === 'false') return false;
  if (/^\d+$/.test(val)) return Number(val);
  return val;
}

function parseNetlifyToml(content: string): ParsedNetlifyToml {
  const root: ParsedNetlifyToml = { build: {}, redirects: [], headers: [] };
  let currentSection: 'build' | 'redirects' | 'headers' | 'other' | null = null;
  let currentRecord: Record<string, string | number | boolean> | null = null;
  let currentHeader: {
    for?: string;
    values: Record<string, string | number | boolean>;
  } | null = null;
  let inHeaderValues = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;

    if (line === '[build]') {
      currentSection = 'build';
      currentRecord = root.build;
      currentHeader = null;
      inHeaderValues = false;
    } else if (line === '[[redirects]]') {
      currentSection = 'redirects';
      currentRecord = {};
      root.redirects.push(currentRecord);
      currentHeader = null;
      inHeaderValues = false;
    } else if (line === '[[headers]]') {
      currentSection = 'headers';
      currentHeader = { values: {} };
      root.headers.push(currentHeader);
      currentRecord = null;
      inHeaderValues = false;
    } else if (line === '[headers.values]' && currentSection === 'headers' && currentHeader) {
      inHeaderValues = true;
    } else if (line.startsWith('[')) {
      currentSection = 'other';
      currentRecord = null;
      currentHeader = null;
      inHeaderValues = false;
    } else {
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim().replace(/^["']|["']$/g, '');
      const value = parseTomlValue(line.slice(eqIdx + 1));

      if (currentSection === 'headers' && currentHeader) {
        if (inHeaderValues) {
          currentHeader.values[key] = value;
        } else if (key === 'for' && typeof value === 'string') {
          currentHeader.for = value;
        }
      } else if (currentRecord) {
        currentRecord[key] = value;
      }
    }
  }

  return root;
}

function attachRuntimeErrorCollectors(page: Page): {
  pageErrors: string[];
  consoleErrors: string[];
} {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  return { pageErrors, consoleErrors };
}

interface ManifestIcon {
  src: string;
  sizes?: string;
  type?: string;
  purpose?: string;
}

interface WebManifest {
  name?: string;
  short_name?: string;
  lang?: string;
  start_url?: string;
  scope?: string;
  display?: string;
  theme_color?: string;
  icons?: ManifestIcon[];
}

test.describe('Tier 2 (BVA & Negative) — Infra, Netlify, PWA Manifest, Offline SW & Responsive UI (F-01..F-05)', () => {
  // ---------------------------------------------------------------------------
  // F-01: Static Production Build (BVA & Negative)
  // ---------------------------------------------------------------------------

  test('[F-01][Tier 2] Unknown SPA route (/rota-inexistente-404) redirects cleanly to /portaria without JS errors', async ({
    page,
  }) => {
    const { pageErrors, consoleErrors } = attachRuntimeErrorCollectors(page);

    await page.goto('/rota-inexistente-404', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId(TEST_IDS.NAV_PORTARIA)).toBeVisible();

    const pathname = new URL(page.url()).pathname;
    expect(pathname).toBe(ROUTES.portaria);
    await assertNoAuthPrompt(page);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('[F-01][Tier 2] Deep-link route with query parameters and hash fragment (/cozinha?turno=manha#topo) hydrates cleanly', async ({
    page,
  }) => {
    const { pageErrors, consoleErrors } = attachRuntimeErrorCollectors(page);

    await page.goto('/cozinha?turno=manha#topo', {
      waitUntil: 'domcontentloaded',
    });
    await expect(page.getByTestId(TEST_IDS.NAV_COZINHA)).toBeVisible();

    const parsed = new URL(page.url());
    expect(parsed.pathname).toBe(ROUTES.cozinha);
    await assertNoAuthPrompt(page);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('[F-01][Tier 2] Requesting missing hashed asset or missing model file returns non-500 and leaves app recoverable', async ({
    page,
    request,
  }) => {
    const { pageErrors } = attachRuntimeErrorCollectors(page);

    const missingAssetRes = await request.get('/assets/missing-000.js');
    expect(missingAssetRes.status()).toBeLessThan(500);

    const missingModelRes = await request.get('/models/missing-000.bin');
    expect(missingModelRes.status()).toBeLessThan(500);

    await navigateOpenRoute(page, ROUTES.portaria);
    await expect(page.getByTestId(TEST_IDS.NAV_PORTARIA)).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test('[F-01][Tier 2] Hard browser reload across nested routes preserves single-root React mount and clean state', async ({
    page,
  }) => {
    const { pageErrors, consoleErrors } = attachRuntimeErrorCollectors(page);

    for (const route of [ROUTES.alunos, ROUTES.dados, ROUTES.refeitorio]) {
      await navigateOpenRoute(page, route);
      await page.reload({ waitUntil: 'load' });
      await expect(page.getByTestId(TEST_IDS.NAV_PORTARIA)).toBeVisible();

      expect(new URL(page.url()).pathname).toBe(route);
      const rootChildren = await page.locator('#root > *').count();
      expect(rootChildren).toBe(1);
    }

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('[F-01][Tier 2] Production HTML contains zero unbundled /src/ TypeScript paths or dev Vite HMR references', async ({
    request,
  }) => {
    const diskHtml = fs.readFileSync(path.join(DIST_DIR, 'index.html'), 'utf8');
    const httpRes = await request.get('/');
    expect(httpRes.status()).toBe(200);
    const httpHtml = await httpRes.text();

    for (const html of [diskHtml, httpHtml]) {
      expect(html).not.toContain('/src/main.tsx');
      expect(html).not.toContain('/@vite/client');
      expect(html).not.toContain('/@react-refresh');
      expect(html).toMatch(
        /<script[^>]+type=["']module["'][^>]+src=["']\/assets\/[^"']+\.js["']/i,
      );
    }
  });

  // ---------------------------------------------------------------------------
  // F-02: Netlify Deployment Config (BVA & Negative)
  // ---------------------------------------------------------------------------

  test('[F-02][Tier 2] Static model, icon, manifest, and SW endpoints are not hijacked by SPA HTML fallback', async ({
    request,
  }) => {
    const manifestJsonRes = await request.get(
      '/models/tiny_face_detector_model-weights_manifest.json',
    );
    expect(manifestJsonRes.status()).toBe(200);
    const manifestJsonText = await manifestJsonRes.text();
    expect(manifestJsonText.toLowerCase()).not.toContain('<!doctype html>');
    expect(Array.isArray(JSON.parse(manifestJsonText))).toBe(true);

    const modelBinRes = await request.get('/models/tiny_face_detector_model.bin');
    expect(modelBinRes.status()).toBe(200);
    const modelBytes = await modelBinRes.body();
    expect(modelBytes.toString('utf8', 0, 15).toLowerCase()).not.toContain(
      '<!doctype html>',
    );

    const iconRes = await request.get('/icons/icon-192.png');
    expect(iconRes.status()).toBe(200);
    const iconBytes = await iconRes.body();
    expect(iconBytes.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );

    const swRes = await request.get('/sw.js');
    expect(swRes.status()).toBe(200);
    const swText = await swRes.text();
    expect(swText.toLowerCase()).not.toContain('<!doctype html>');
    expect(swText).toContain('precacheAndRoute');
  });

  test('[F-02][Tier 2] netlify.toml redirect table has no force = true catch-all, no redirect loops, and valid 200 status', () => {
    const parsed = parseNetlifyToml(
      fs.readFileSync(path.join(PROJECT_ROOT, 'netlify.toml'), 'utf8'),
    );

    expect(parsed.redirects.length).toBeGreaterThanOrEqual(1);
    for (const rule of parsed.redirects) {
      expect(rule.force).not.toBe(true);
      expect(rule.from).not.toBe(rule.to);
    }

    const catchAll = parsed.redirects.find((r) => r.from === '/*');
    expect(catchAll).toBeDefined();
    expect(catchAll?.status).toBe(200);
    expect(catchAll?.to).toBe('/index.html');
  });

  test('[F-02][Tier 2] Permissions-Policy header in netlify.toml neither disables camera=() nor opens wildcard camera=*', () => {
    const parsed = parseNetlifyToml(
      fs.readFileSync(path.join(PROJECT_ROOT, 'netlify.toml'), 'utf8'),
    );

    const globalHeader = parsed.headers.find((h) => h.for === '/*');
    expect(globalHeader).toBeDefined();
    const policy = String(globalHeader?.values['Permissions-Policy'] ?? '');

    expect(policy).toContain('camera=(self)');
    expect(policy).not.toContain('camera=()');
    expect(policy).not.toContain('camera=*');
    expect(policy).toContain('microphone=()');
    expect(policy).toContain('geolocation=()');
  });

  test('[F-02][Tier 2] Trailing-slash route variants (/portaria/, /cozinha/, /alunos/) render without redirect loops', async ({
    page,
  }) => {
    for (const trailingRoute of ['/portaria/', '/cozinha/', '/alunos/']) {
      const response = await page.goto(trailingRoute, {
        waitUntil: 'domcontentloaded',
      });
      expect(response?.status() ?? 200).toBeLessThan(400);
      await expect(page.getByTestId(TEST_IDS.NAV_PORTARIA)).toBeVisible();
      await assertNoAuthPrompt(page);
    }
  });

  test('[F-02][Tier 2] Every non-wildcard path in netlify.toml [[headers]] maps to an actual emitted file in dist/', () => {
    const parsed = parseNetlifyToml(
      fs.readFileSync(path.join(PROJECT_ROOT, 'netlify.toml'), 'utf8'),
    );

    const nonWildcardTargets = parsed.headers
      .map((h) => h.for)
      .filter((target): target is string => Boolean(target && target !== '/*'));

    expect(nonWildcardTargets.length).toBeGreaterThanOrEqual(3);
    for (const target of nonWildcardTargets) {
      const diskPath = path.join(DIST_DIR, target.replace(/^\/+/, ''));
      expect(fs.existsSync(diskPath), `Missing dist file for ${target}`).toBe(
        true,
      );
      expect(fs.statSync(diskPath).size).toBeGreaterThan(0);
    }
  });

  // ---------------------------------------------------------------------------
  // F-03: Installable PWA Manifest (BVA & Negative)
  // ---------------------------------------------------------------------------

  test('[F-03][Tier 2] Manifest name and short_name lengths and UTF-8 Portuguese characters stay within PWA bounds', async ({
    request,
  }) => {
    const res = await request.get('/manifest.webmanifest');
    expect(res.status()).toBe(200);
    const manifest = (await res.json()) as WebManifest;

    const name = manifest.name ?? '';
    const shortName = manifest.short_name ?? '';

    expect(name.length).toBeGreaterThanOrEqual(5);
    expect(name.length).toBeLessThanOrEqual(64);
    expect(shortName.length).toBeGreaterThanOrEqual(3);
    expect(shortName.length).toBeLessThanOrEqual(20);
    expect(name).not.toContain('\uFFFD');
    expect(shortName).not.toContain('\uFFFD');
    expect(name).toContain('Escola');
  });

  test('[F-03][Tier 2] Manifest icons separate any and maskable purposes without combined "any maskable" anti-pattern', async ({
    request,
  }) => {
    const res = await request.get('/manifest.webmanifest');
    expect(res.status()).toBe(200);
    const manifest = (await res.json()) as WebManifest;
    const icons = manifest.icons ?? [];

    for (const icon of icons) {
      const purposes = (icon.purpose ?? '')
        .split(/\s+/)
        .filter((p) => p.length > 0);
      expect(
        purposes.includes('any') && purposes.includes('maskable'),
      ).toBe(false);
    }

    const anySizes = new Set(
      icons.filter((i) => i.purpose === 'any').map((i) => i.sizes),
    );
    const maskableSizes = new Set(
      icons.filter((i) => i.purpose === 'maskable').map((i) => i.sizes),
    );

    expect(anySizes.has('192x192')).toBe(true);
    expect(anySizes.has('512x512')).toBe(true);
    expect(maskableSizes.has('192x192')).toBe(true);
    expect(maskableSizes.has('512x512')).toBe(true);
  });

  test('[F-03][Tier 2] All manifest icon URLs and start_url stay within same-origin scope without external URLs', async ({
    request,
  }) => {
    const res = await request.get('/manifest.webmanifest');
    expect(res.status()).toBe(200);
    const manifest = (await res.json()) as WebManifest;

    const scope = manifest.scope ?? '/';
    const startUrl = manifest.start_url ?? '/';
    expect(startUrl.startsWith(scope)).toBe(true);
    expect(startUrl).not.toMatch(/^https?:\/\//i);

    for (const icon of manifest.icons ?? []) {
      expect(icon.src.startsWith('/')).toBe(true);
      expect(icon.src).not.toMatch(/^(?:https?:)?\/\//i);
    }
  });

  test('[F-03][Tier 2] Manifest and 192/512 icons remain readable from Service Worker cache when completely offline', async () => {
    const handle = await launchOfflineReadyContext(undefined, {
      goOffline: true,
    });
    try {
      const offlineCheck = await handle.page.evaluate(async () => {
        const isOnline = navigator.onLine;
        const manifestRes = await fetch('/manifest.webmanifest');
        const manifestJson = (await manifestRes.json()) as { lang?: string };

        const icon192Res = await fetch('/icons/icon-192.png');
        const icon192Blob = await icon192Res.blob();

        const icon512Res = await fetch('/icons/icon-512.png');
        const icon512Blob = await icon512Res.blob();

        return {
          isOnline,
          manifestOk: manifestRes.ok,
          manifestLang: manifestJson.lang ?? null,
          icon192Ok: icon192Res.ok,
          icon192Size: icon192Blob.size,
          icon512Ok: icon512Res.ok,
          icon512Size: icon512Blob.size,
        };
      });

      expect(offlineCheck.isOnline).toBe(false);
      expect(offlineCheck.manifestOk).toBe(true);
      expect(offlineCheck.manifestLang).toBe('pt-BR');
      expect(offlineCheck.icon192Ok).toBe(true);
      expect(offlineCheck.icon192Size).toBeGreaterThan(0);
      expect(offlineCheck.icon512Ok).toBe(true);
      expect(offlineCheck.icon512Size).toBeGreaterThan(0);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-03][Tier 2] Manifest theme_color matches HTML meta[name="theme-color"] exactly', async ({
    page,
    request,
  }) => {
    const res = await request.get('/manifest.webmanifest');
    expect(res.status()).toBe(200);
    const manifest = (await res.json()) as WebManifest;

    await navigateOpenRoute(page, ROUTES.home);
    const metaThemeColor = await page.evaluate(
      () =>
        document
          .querySelector('meta[name="theme-color"]')
          ?.getAttribute('content') ?? '',
    );

    expect(manifest.theme_color).toBeTruthy();
    expect(metaThemeColor).toBeTruthy();
    expect(manifest.theme_color?.toLowerCase()).toBe(
      metaThemeColor.toLowerCase(),
    );
  });

  // ---------------------------------------------------------------------------
  // F-04: Offline Service Worker + Local AI Models (BVA & Negative)
  // ---------------------------------------------------------------------------

  test('[F-04][Tier 2] navigateFallbackDenylist excludes /models/* and /icons/* so missing model files never return index.html', async () => {
    const swContent = fs.readFileSync(path.join(DIST_DIR, 'sw.js'), 'utf8');
    expect(swContent).toContain('/^\\/models\\//');
    expect(swContent).toContain('/^\\/icons\\//');

    const handle = await launchOfflineReadyContext(undefined, {
      goOffline: true,
    });
    try {
      const probes = await handle.page.evaluate(async () => {
        const probe = async (
          url: string,
        ): Promise<{ rejected: boolean; ok: boolean; contentType: string; bodyPrefix: string }> => {
          try {
            const res = await fetch(url);
            const text = await res.text();
            return {
              rejected: false,
              ok: res.ok,
              contentType: res.headers.get('content-type') ?? '',
              bodyPrefix: text.slice(0, 80).toLowerCase(),
            };
          } catch {
            return {
              rejected: true,
              ok: false,
              contentType: '',
              bodyPrefix: '',
            };
          }
        };

        return {
          missingModel: await probe('/models/missing-model.bin'),
          missingIcon: await probe('/icons/missing-icon.png'),
        };
      });

      for (const result of [probes.missingModel, probes.missingIcon]) {
        if (!result.rejected) {
          expect(result.ok).toBe(false);
          expect(result.contentType.toLowerCase()).not.toContain('text/html');
          expect(result.bodyPrefix).not.toContain('<!doctype html>');
        } else {
          expect(result.rejected).toBe(true);
        }
      }
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-04][Tier 2] Rapid offline -> online -> offline transitions update navigator.onLine and offline-indicator without reload breakage', async () => {
    const handle = await launchOfflineReadyContext(undefined, {
      goOffline: true,
    });
    try {
      const pageErrors: string[] = [];
      handle.page.on('pageerror', (err) => pageErrors.push(err.message));

      const badge = handle.page.getByTestId(TEST_IDS.OFFLINE_INDICATOR);
      expect(await handle.page.evaluate(() => navigator.onLine)).toBe(false);
      await expect(badge).toContainText(/Modo Offline/i);

      await goOnlineAndReload(handle.context, handle.page);
      expect(await handle.page.evaluate(() => navigator.onLine)).toBe(true);
      await expect(badge).toContainText(/Online/i);

      await handle.context.setOffline(true);
      await handle.page.waitForFunction(() => navigator.onLine === false);
      await expect(badge).toContainText(/Modo Offline/i);
      await expect(handle.page.getByTestId(TEST_IDS.NAV_PORTARIA)).toBeVisible();

      expect(pageErrors).toEqual([]);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-04][Tier 2] Large 6.44 MB face_recognition_model.bin (> 2 MiB default Workbox limit, < 12 MiB cap) is fully precached', async () => {
    const diskSize = fs.statSync(
      path.join(PUBLIC_MODELS_DIR, 'face_recognition_model.bin'),
    ).size;
    expect(diskSize).toBeGreaterThan(2 * 1024 * 1024);
    expect(diskSize).toBeLessThan(12 * 1024 * 1024);

    const handle = await launchOfflineReadyContext(undefined, {
      goOffline: true,
    });
    try {
      const fetchedBytes = await handle.page.evaluate(async () => {
        const res = await fetch('/models/face_recognition_model.bin');
        if (!res.ok) {
          throw new Error(`Offline model fetch failed with status ${res.status}`);
        }
        const buf = await res.arrayBuffer();
        return buf.byteLength;
      });

      expect(fetchedBytes).toBe(diskSize);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-04][Tier 2] All 6 AI model files (.json and .bin) resolve simultaneously from SW cache while offline', async () => {
    const expectedBinSizes: Record<string, number> = {};
    for (const model of REQUIRED_MODELS) {
      if (model.endsWith('.bin')) {
        expectedBinSizes[model] = fs.statSync(
          path.join(PUBLIC_MODELS_DIR, model),
        ).size;
      }
    }

    const handle = await launchOfflineReadyContext(undefined, {
      goOffline: true,
    });
    try {
      const results = await handle.page.evaluate(
        async (modelFiles: readonly string[]) => {
          return Promise.all(
            modelFiles.map(async (file) => {
              const res = await fetch(`/models/${file}`);
              if (file.endsWith('.json')) {
                const parsed = (await res.json()) as unknown;
                return {
                  file,
                  ok: res.ok,
                  isArray: Array.isArray(parsed),
                  byteLength: 0,
                };
              }
              const buf = await res.arrayBuffer();
              return {
                file,
                ok: res.ok,
                isArray: false,
                byteLength: buf.byteLength,
              };
            }),
          );
        },
        [...REQUIRED_MODELS],
      );

      expect(results).toHaveLength(6);
      for (const item of results) {
        expect(item.ok, `${item.file} failed offline`).toBe(true);
        if (item.file.endsWith('.json')) {
          expect(item.isArray).toBe(true);
        } else {
          expect(item.byteLength).toBe(expectedBinSizes[item.file]);
        }
      }
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-04][Tier 2] Reopening a new persistent browser session while offline from the start boots cleanly from persisted SW cache', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-cold-offline-'));
    const channel = resolveChromiumChannel();

    try {
      const seedHandle = await launchOfflineReadyContext(tempDir, {
        cleanupUserDataDir: false,
        goOffline: false,
      });
      await seedHandle.context.close();

      const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'];
      if (process.env.PW_DISABLE_SWIFTSHADER !== '1') {
        args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader');
      }

      const coldContext = await chromium.launchPersistentContext(tempDir, {
        ...(channel ? { channel } : {}),
        headless: true,
        baseURL: 'http://localhost:4173',
        viewport: VIEWPORTS.DESKTOP,
        locale: 'pt-BR',
        timezoneId: 'America/Sao_Paulo',
        serviceWorkers: 'allow',
        permissions: ['camera'],
        args,
      });

      try {
        await coldContext.setOffline(true);
        const page = coldContext.pages()[0] ?? (await coldContext.newPage());
        const pageErrors: string[] = [];
        page.on('pageerror', (err) => pageErrors.push(err.message));

        await page.goto(ROUTES.portaria, { waitUntil: 'domcontentloaded' });
        await expect(page.getByTestId(TEST_IDS.NAV_PORTARIA)).toBeVisible();
        await expect(
          page.getByTestId(TEST_IDS.OFFLINE_INDICATOR),
        ).toContainText(/Modo Offline/i);
        await assertNoAuthPrompt(page);
        expect(pageErrors).toEqual([]);
      } finally {
        await coldContext.close();
      }
    } finally {
      await rmDirSafe(tempDir);
    }
  });

  // ---------------------------------------------------------------------------
  // F-05: Mobile-First & Totem Responsive UI (BVA & Negative)
  // ---------------------------------------------------------------------------

  test('[F-05][Tier 2] Narrow mobile boundary viewport (360x640) keeps zero overflow and non-overlapping >= 44px bottom nav tabs', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 640 });

    for (const route of OPERATIONAL_ROUTES) {
      await navigateOpenRoute(page, route);
      await assertNoHorizontalOverflow(page);

      const rects: Array<{ x: number; y: number; width: number; height: number }> =
        [];
      for (const navId of NAV_TEST_IDS) {
        const locator = page.getByTestId(navId);
        await assertMinTouchTarget(locator, 44);
        const box = await locator.boundingBox();
        expect(box).not.toBeNull();
        if (box) {
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(360 + 1);
          rects.push(box);
        }
      }

      rects.sort((a, b) => a.x - b.x);
      for (let i = 0; i < rects.length - 1; i += 1) {
        expect(rects[i]!.x + rects[i]!.width).toBeLessThanOrEqual(
          rects[i + 1]!.x + 1,
        );
      }
    }
  });

  test('[F-05][Tier 2] Tailwind md breakpoint boundary (767px bottom-docked nav vs 768px static top nav) transitions cleanly', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 767, height: 1024 });
    await navigateOpenRoute(page, ROUTES.portaria);
    await assertNoHorizontalOverflow(page);

    const navAt767 = await page.locator('nav').boundingBox();
    expect(navAt767).not.toBeNull();
    if (navAt767) {
      expect(navAt767.y).toBeGreaterThan(900);
    }

    await page.setViewportSize({ width: 768, height: 1024 });
    await assertNoHorizontalOverflow(page);

    const navAt768 = await page.locator('nav').boundingBox();
    expect(navAt768).not.toBeNull();
    if (navAt768) {
      expect(navAt768.y).toBeLessThan(300);
    }
  });

  test('[F-05][Tier 2] Fixed mobile bottom nav never obscures bottom-most main content when scrolled to end on 390x844', async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORTS.MOBILE_PORTRAIT);

    for (const route of OPERATIONAL_ROUTES) {
      await navigateOpenRoute(page, route);

      const clearance = await page.evaluate(() => {
        window.scrollTo(0, document.documentElement.scrollHeight);
        const mainEl = document.querySelector('main');
        const navEl = document.querySelector('nav');
        if (!mainEl || !navEl) {
          return null;
        }
        const style = window.getComputedStyle(mainEl);
        const paddingBottom = Number.parseFloat(style.paddingBottom) || 0;
        const navRect = navEl.getBoundingClientRect();
        const lastChild = mainEl.lastElementChild;
        const lastChildBottom = lastChild
          ? lastChild.getBoundingClientRect().bottom
          : mainEl.getBoundingClientRect().bottom;
        return {
          paddingBottom,
          navHeight: navRect.height,
          navTop: navRect.top,
          lastChildBottom,
        };
      });

      expect(clearance).not.toBeNull();
      if (clearance) {
        const hasClearance =
          clearance.paddingBottom >= clearance.navHeight ||
          clearance.lastChildBottom <= clearance.navTop + 1;
        expect(hasClearance).toBe(true);
      }
    }
  });

  test('[F-05][Tier 2] Live online/offline toggle updates offline-indicator without interrupting navigation on 390x844', async ({
    page,
    context,
  }) => {
    await page.setViewportSize(VIEWPORTS.MOBILE_PORTRAIT);
    await navigateOpenRoute(page, ROUTES.portaria);

    const badge = page.getByTestId(TEST_IDS.OFFLINE_INDICATOR);
    await expect(badge).toContainText(/Online/i);

    await context.setOffline(true);
    await expect(badge).toContainText(/Modo Offline/i);

    await page.getByTestId(TEST_IDS.NAV_COZINHA).click();
    expect(new URL(page.url()).pathname).toBe(ROUTES.cozinha);
    await expect(badge).toContainText(/Modo Offline/i);

    await page.getByTestId(TEST_IDS.NAV_ALUNOS).click();
    expect(new URL(page.url()).pathname).toBe(ROUTES.alunos);
    await expect(badge).toContainText(/Modo Offline/i);

    await context.setOffline(false);
    await expect(badge).toContainText(/Online/i);
  });

  test('[F-05][Tier 2] Landscape tablet (1024x768) and wide desktop (1440x900) keep header title and offline-indicator non-overlapping', async ({
    page,
  }) => {
    const wideViewports = [
      { width: 1024, height: 768 },
      { width: 1440, height: 900 },
    ] as const;

    for (const vp of wideViewports) {
      await page.setViewportSize(vp);
      for (const route of [ROUTES.portaria, ROUTES.cozinha]) {
        await navigateOpenRoute(page, route);
        await assertNoHorizontalOverflow(page);

        const titleBox = await page.locator('header h1').first().boundingBox();
        const badgeBox = await page
          .getByTestId(TEST_IDS.OFFLINE_INDICATOR)
          .boundingBox();
        const navFirst = await page
          .getByTestId(TEST_IDS.NAV_PORTARIA)
          .boundingBox();
        const navLast = await page
          .getByTestId(TEST_IDS.NAV_DADOS)
          .boundingBox();

        expect(titleBox).not.toBeNull();
        expect(badgeBox).not.toBeNull();
        expect(navFirst).not.toBeNull();
        expect(navLast).not.toBeNull();

        if (titleBox && badgeBox && navFirst && navLast) {
          expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(
            badgeBox.x + 1,
          );
          expect(Math.abs(navFirst.y - navLast.y)).toBeLessThanOrEqual(2);
        }
      }
    }
  });
});
