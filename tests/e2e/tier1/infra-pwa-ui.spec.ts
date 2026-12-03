import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  VIEWPORTS,
  assertMinTouchTarget,
  assertNoHorizontalOverflow,
} from '../helpers/mobile-ergonomics';
import { attachExternalNetworkAudit } from '../helpers/network-audit';
import { launchOfflineReadyContext } from '../helpers/pwa-offline';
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

const REQUIRED_ICONS = [
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-192.png',
  'icon-maskable-512.png',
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

const FORBIDDEN_HOST_PATTERNS = [
  'cdn.jsdelivr.net',
  'unpkg.com',
  'cdnjs.cloudflare.com',
  'esm.sh',
  'skypack.dev',
  'jspm.io',
  'tfhub.dev',
  'storage.googleapis.com',
  'raw.githubusercontent.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'supabase.co',
  'firebaseio.com',
  'firestore.googleapis.com',
  'mongodb.com',
  'neon.tech',
  'upstash.io',
  'turso.tech',
  'justadudewhohacks',
] as const;

const BENIGN_EXACT_URLS = new Set<string>([
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1999/xhtml',
  'http://www.w3.org/1998/Math/MathML',
  'http://www.w3.org/1999/xlink',
  'http://www.w3.org/XML/1998/namespace',
  'https://reactjs.org/docs/error-decoder.html',
  'https://reactrouter.com/en/main/routers/picking-a-router',
]);

function isBenignBundleUrl(rawUrl: string): boolean {
  const cleanUrl = rawUrl.trim().replace(/[.,;!?]+$/, '');
  if (!cleanUrl) return false;
  let parsed: URL;
  try {
    parsed = new URL(cleanUrl);
  } catch {
    return false;
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return false;
  }
  if (parsed.protocol === 'http:' && parsed.hostname === 'localhost') {
    return true;
  }
  if (BENIGN_EXACT_URLS.has(cleanUrl)) {
    return true;
  }
  if (
    parsed.protocol === 'https:' &&
    parsed.hostname === 'react.dev' &&
    (parsed.pathname === '/errors' || parsed.pathname.startsWith('/errors/'))
  ) {
    return true;
  }
  return false;
}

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
  background_color?: string;
  theme_color?: string;
  icons?: ManifestIcon[];
}

test.describe('Tier 1 — Infra, Netlify, PWA Manifest, Offline SW & Responsive UI (F-01..F-05)', () => {
  // ---------------------------------------------------------------------------
  // F-01: Static Production Build
  // ---------------------------------------------------------------------------

  test('[F-01][Tier 1] Production index.html serves pt-BR shell with bundled module assets and zero runtime errors', async ({
    page,
    request,
  }) => {
    const { pageErrors, consoleErrors } = attachRuntimeErrorCollectors(page);
    const networkAudit = attachExternalNetworkAudit(page);

    try {
      const response = await request.get('/');
      expect(response.status()).toBe(200);
      expect(response.headers()['content-type'] ?? '').toContain('text/html');

      const html = await response.text();
      expect(html).toContain('lang="pt-BR"');
      expect(html).toContain('id="root"');
      expect(html).toContain('/manifest.webmanifest');
      expect(html).toContain('/registerSW.js');

      await navigateOpenRoute(page, ROUTES.portaria);
      await expect(page.getByTestId(TEST_IDS.NAV_PORTARIA)).toBeVisible();

      const rootChildCount = await page.locator('#root > *').count();
      expect(rootChildCount).toBeGreaterThan(0);

      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
      networkAudit.assertZeroExternalRequests();
    } finally {
      networkAudit.detach();
    }
  });

  test('[F-01][Tier 1] All hashed JS and CSS assets referenced by production index.html load with 200 OK and valid MIME types', async ({
    request,
  }) => {
    const htmlRes = await request.get('/');
    expect(htmlRes.status()).toBe(200);
    const html = await htmlRes.text();

    const jsMatches = Array.from(
      html.matchAll(/src=["'](\/assets\/[^"']+\.js)["']/g),
    ).map((m) => m[1]!);
    const cssMatches = Array.from(
      html.matchAll(/href=["'](\/assets\/[^"']+\.css)["']/g),
    ).map((m) => m[1]!);

    expect(jsMatches.length).toBeGreaterThanOrEqual(1);
    expect(cssMatches.length).toBeGreaterThanOrEqual(1);

    for (const assetPath of jsMatches) {
      const res = await request.get(assetPath);
      expect(res.status()).toBe(200);
      expect(res.headers()['content-type'] ?? '').toMatch(/javascript/i);
      const body = await res.text();
      expect(body.length).toBeGreaterThan(0);
      expect(fs.existsSync(path.join(DIST_DIR, assetPath.replace(/^\/+/, '')))).toBe(
        true,
      );
    }

    for (const cssPath of cssMatches) {
      const res = await request.get(cssPath);
      expect(res.status()).toBe(200);
      expect(res.headers()['content-type'] ?? '').toMatch(/text\/css/i);
      const body = await res.text();
      expect(body.length).toBeGreaterThan(0);
      expect(fs.existsSync(path.join(DIST_DIR, cssPath.replace(/^\/+/, '')))).toBe(
        true,
      );
    }
  });

  test('[F-01][Tier 1] Zero external CDN URLs or remote endpoints in built dist/assets and runtime route navigation', async ({
    page,
  }) => {
    const distHtml = fs.readFileSync(path.join(DIST_DIR, 'index.html'), 'utf8');
    expect(distHtml).not.toMatch(
      /<(script|link)[^>]+(src|href)=["'](?:https?:)?\/\//i,
    );

    const assetsDir = path.join(DIST_DIR, 'assets');
    expect(fs.existsSync(assetsDir)).toBe(true);
    const scanFiles = fs
      .readdirSync(assetsDir)
      .filter((name) => name.endsWith('.js') || name.endsWith('.css'));
    expect(scanFiles.length).toBeGreaterThan(0);

    for (const fileName of scanFiles) {
      const content = fs.readFileSync(path.join(assetsDir, fileName), 'utf8');
      const lower = content.toLowerCase();

      for (const host of FORBIDDEN_HOST_PATTERNS) {
        expect(lower, `Forbidden host ${host} in ${fileName}`).not.toContain(
          host,
        );
      }

      expect(content).not.toMatch(/\bfetch\s*\(\s*["'`](?:https?:)?\/\//i);
      expect(content).not.toMatch(/\bWebSocket\s*\(\s*["'`](?:wss?:)?\/\//i);
      if (fileName.endsWith('.css')) {
        expect(content).not.toMatch(
          /@import\s+(?:url\s*\(\s*)?["']?(?:(?:https?:)?\/\/)/i,
        );
      }

      const httpMatches = content.match(/https?:\/\/[^\s"'`<>\\)]+/gi) ?? [];
      for (const url of httpMatches) {
        expect(
          isBenignBundleUrl(url),
          `Unexpected external URL "${url}" in dist/assets/${fileName}`,
        ).toBe(true);
      }
    }

    const networkAudit = attachExternalNetworkAudit(page);
    try {
      for (const route of OPERATIONAL_ROUTES) {
        await navigateOpenRoute(page, route);
      }
      networkAudit.assertZeroExternalRequests();
    } finally {
      networkAudit.detach();
    }
  });

  test('[F-01][Tier 1] Production dist/ preserves all PWA metadata, 4 PNG icons, and 6 local biometric model files', async ({
    request,
  }) => {
    const expectedFiles: Array<{ urlPath: string; diskPath: string }> = [
      {
        urlPath: '/manifest.webmanifest',
        diskPath: path.join(DIST_DIR, 'manifest.webmanifest'),
      },
      { urlPath: '/sw.js', diskPath: path.join(DIST_DIR, 'sw.js') },
      {
        urlPath: '/registerSW.js',
        diskPath: path.join(DIST_DIR, 'registerSW.js'),
      },
      ...REQUIRED_ICONS.map((icon) => ({
        urlPath: `/icons/${icon}`,
        diskPath: path.join(DIST_DIR, 'icons', icon),
      })),
      ...REQUIRED_MODELS.map((model) => ({
        urlPath: `/models/${model}`,
        diskPath: path.join(DIST_DIR, 'models', model),
      })),
    ];

    expect(expectedFiles).toHaveLength(13);

    for (const item of expectedFiles) {
      expect(fs.existsSync(item.diskPath), `Missing ${item.diskPath}`).toBe(
        true,
      );
      expect(fs.statSync(item.diskPath).size).toBeGreaterThan(0);

      const res = await request.get(item.urlPath);
      expect(res.status(), `GET ${item.urlPath}`).toBe(200);
      const body = await res.body();
      expect(body.byteLength).toBeGreaterThan(0);
    }

    expect(fs.existsSync(path.join(DIST_DIR, 'index.html'))).toBe(true);
    expect(fs.statSync(path.join(DIST_DIR, 'index.html')).size).toBeGreaterThan(
      0,
    );
  });

  test('[F-01][Tier 1] Production bundle runs cleanly in browser without Vite dev client or Node fs/path runtime leaks', async ({
    page,
  }) => {
    const { pageErrors, consoleErrors } = attachRuntimeErrorCollectors(page);
    const assetsDir = path.join(DIST_DIR, 'assets');
    const jsBundles = fs
      .readdirSync(assetsDir)
      .filter((f) => f.endsWith('.js'));
    expect(jsBundles.length).toBeGreaterThanOrEqual(1);

    for (const route of [ROUTES.portaria, ROUTES.alunos, ROUTES.dados]) {
      await navigateOpenRoute(page, route);
      const preambleCheck = await page.evaluate(() => {
        const win = window as unknown as Record<string, unknown>;
        return {
          hasVitePreamble:
            typeof win.__vite_plugin_react_preamble_installed__ !== 'undefined',
          hasViteHot: typeof win.__vite__ !== 'undefined',
          rootTextLength:
            document.getElementById('root')?.innerText.trim().length ?? 0,
        };
      });
      expect(preambleCheck.hasVitePreamble).toBe(false);
      expect(preambleCheck.hasViteHot).toBe(false);
      expect(preambleCheck.rootTextLength).toBeGreaterThan(0);
    }

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  // ---------------------------------------------------------------------------
  // F-02: Netlify Deployment Config
  // ---------------------------------------------------------------------------

  test('[F-02][Tier 1] netlify.toml [build] section configures npm run build and publishes dist/ matching build output', () => {
    const tomlPath = path.join(PROJECT_ROOT, 'netlify.toml');
    expect(fs.existsSync(tomlPath)).toBe(true);

    const parsed = parseNetlifyToml(fs.readFileSync(tomlPath, 'utf8'));
    const pkg = JSON.parse(
      fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'),
    ) as { scripts?: Record<string, string> };

    expect(typeof parsed.build.command).toBe('string');
    expect(String(parsed.build.command)).toContain('npm run build');
    expect(typeof pkg.scripts?.build).toBe('string');
    expect(parsed.build.publish).toBe('dist');
    expect(fs.existsSync(path.join(DIST_DIR, 'index.html'))).toBe(true);
  });

  test('[F-02][Tier 1] netlify.toml SPA redirect rewrites /* to /index.html with status 200 and force = false', async ({
    page,
    request,
  }) => {
    const parsed = parseNetlifyToml(
      fs.readFileSync(path.join(PROJECT_ROOT, 'netlify.toml'), 'utf8'),
    );

    const spaRedirect = parsed.redirects.find(
      (rule) => rule.from === '/*' && rule.to === '/index.html',
    );
    expect(spaRedirect).toBeDefined();
    expect(spaRedirect?.status).toBe(200);
    expect(spaRedirect?.force).toBe(false);

    await navigateOpenRoute(page, ROUTES.portaria);
    await expect(page.getByTestId(TEST_IDS.NAV_PORTARIA)).toBeVisible();

    const manifestRes = await request.get('/manifest.webmanifest');
    expect(manifestRes.status()).toBe(200);
    const manifestText = await manifestRes.text();
    expect(manifestText.trim().startsWith('{')).toBe(true);
    expect(manifestText).not.toContain('<!doctype html>');
  });

  test('[F-02][Tier 1] netlify.toml /* headers enable self-origin camera and disable microphone and geolocation', async ({
    page,
  }) => {
    const parsed = parseNetlifyToml(
      fs.readFileSync(path.join(PROJECT_ROOT, 'netlify.toml'), 'utf8'),
    );

    const globalHeader = parsed.headers.find((h) => h.for === '/*');
    expect(globalHeader).toBeDefined();

    const permissionsPolicy = String(
      globalHeader?.values['Permissions-Policy'] ?? '',
    );
    expect(permissionsPolicy).toContain('camera=(self)');
    expect(permissionsPolicy).toContain('microphone=()');
    expect(permissionsPolicy).toContain('geolocation=()');
    expect(globalHeader?.values['X-Content-Type-Options']).toBe('nosniff');
    expect(globalHeader?.values['Referrer-Policy']).toBe(
      'strict-origin-when-cross-origin',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    const hasGetUserMedia = await page.evaluate(
      () => typeof navigator.mediaDevices?.getUserMedia === 'function',
    );
    expect(hasGetUserMedia).toBe(true);
  });

  test('[F-02][Tier 1] netlify.toml sets no-cache directives on /sw.js, /registerSW.js, and /manifest.webmanifest', async ({
    request,
  }) => {
    const parsed = parseNetlifyToml(
      fs.readFileSync(path.join(PROJECT_ROOT, 'netlify.toml'), 'utf8'),
    );

    for (const target of ['/sw.js', '/registerSW.js']) {
      const headerBlock = parsed.headers.find((h) => h.for === target);
      expect(headerBlock, `Missing header for ${target}`).toBeDefined();
      const cacheControl = String(
        headerBlock?.values['Cache-Control'] ?? '',
      ).toLowerCase();
      expect(cacheControl).toContain('no-cache');
      expect(cacheControl).toContain('no-store');
      expect(cacheControl).toContain('must-revalidate');

      const res = await request.get(target);
      expect(res.status()).toBe(200);
    }

    const manifestHeader = parsed.headers.find(
      (h) => h.for === '/manifest.webmanifest',
    );
    expect(manifestHeader).toBeDefined();
    const manifestCc = String(
      manifestHeader?.values['Cache-Control'] ?? '',
    ).toLowerCase();
    expect(manifestCc).toContain('no-cache');
    expect(manifestCc).toContain('must-revalidate');

    const manifestRes = await request.get('/manifest.webmanifest');
    expect(manifestRes.status()).toBe(200);
  });

  test('[F-02][Tier 1] Direct SPA navigation to / and all 5 operational routes renders open AppShell with zero auth prompts', async ({
    page,
  }) => {
    const allRoutes: readonly AppRoute[] = [ROUTES.home, ...OPERATIONAL_ROUTES];
    for (const route of allRoutes) {
      await navigateOpenRoute(page, route);
      for (const navTestId of NAV_TEST_IDS) {
        await expect(page.getByTestId(navTestId)).toBeVisible();
      }
    }
  });

  // ---------------------------------------------------------------------------
  // F-03: Installable PWA Manifest
  // ---------------------------------------------------------------------------

  test('[F-03][Tier 1] HTML <head> exposes manifest link, theme-color, apple-touch-icon, and pt-BR lang', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.home);

    const headInfo = await page.evaluate(() => ({
      lang: document.documentElement.getAttribute('lang'),
      manifestHref: document
        .querySelector('link[rel="manifest"]')
        ?.getAttribute('href'),
      themeColor: document
        .querySelector('meta[name="theme-color"]')
        ?.getAttribute('content'),
      iconHref: document
        .querySelector('link[rel="icon"]')
        ?.getAttribute('href'),
      appleIconHref: document
        .querySelector('link[rel="apple-touch-icon"]')
        ?.getAttribute('href'),
    }));

    expect(headInfo.lang).toBe('pt-BR');
    expect(headInfo.manifestHref).toBe('/manifest.webmanifest');
    expect(headInfo.themeColor).toBe('#0f766e');
    expect(headInfo.iconHref).toBe('/icons/icon-192.png');
    expect(headInfo.appleIconHref).toBe('/icons/icon-192.png');
  });

  test('[F-03][Tier 1] /manifest.webmanifest returns valid JSON with pt-BR metadata and standalone display mode', async ({
    request,
  }) => {
    const res = await request.get('/manifest.webmanifest');
    expect(res.status()).toBe(200);

    const manifest = (await res.json()) as WebManifest;
    expect(manifest.lang).toBe('pt-BR');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(typeof manifest.name).toBe('string');
    expect(manifest.name?.trim().length).toBeGreaterThan(0);
    expect(typeof manifest.short_name).toBe('string');
    expect(manifest.short_name?.trim().length).toBeGreaterThan(0);
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  test('[F-03][Tier 1] Manifest declares required 192x192 and 512x512 icons for both any and maskable purposes', async ({
    request,
  }) => {
    const res = await request.get('/manifest.webmanifest');
    expect(res.status()).toBe(200);
    const manifest = (await res.json()) as WebManifest;

    const icons = manifest.icons ?? [];
    expect(icons.length).toBeGreaterThanOrEqual(4);

    for (const icon of icons) {
      expect(icon.type).toBe('image/png');
    }

    const hasMatch = (size: string, purpose: string): boolean =>
      icons.some(
        (icon) =>
          icon.sizes === size &&
          (icon.purpose ?? '').split(/\s+/).includes(purpose),
      );

    expect(hasMatch('192x192', 'any')).toBe(true);
    expect(hasMatch('512x512', 'any')).toBe(true);
    expect(hasMatch('192x192', 'maskable')).toBe(true);
    expect(hasMatch('512x512', 'maskable')).toBe(true);
  });

  test('[F-03][Tier 1] Every icon referenced in manifest.webmanifest fetches as valid PNG with matching IHDR dimensions', async ({
    request,
  }) => {
    const manifestRes = await request.get('/manifest.webmanifest');
    expect(manifestRes.status()).toBe(200);
    const manifest = (await manifestRes.json()) as WebManifest;
    const icons = manifest.icons ?? [];
    expect(icons.length).toBeGreaterThanOrEqual(4);

    const pngMagic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

    for (const icon of icons) {
      const res = await request.get(icon.src);
      expect(res.status(), `GET ${icon.src}`).toBe(200);
      expect(res.headers()['content-type'] ?? '').toContain('image/png');

      const buf = await res.body();
      expect(buf.byteLength).toBeGreaterThanOrEqual(24);
      for (let i = 0; i < pngMagic.length; i += 1) {
        expect(buf[i]).toBe(pngMagic[i]);
      }

      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      expect(`${width}x${height}`).toBe(icon.sizes);
    }
  });

  test('[F-03][Tier 1] Manifest start_url launches directly into operational pt-BR AppShell without login or PIN', async ({
    page,
    request,
  }) => {
    const manifestRes = await request.get('/manifest.webmanifest');
    expect(manifestRes.status()).toBe(200);
    const manifest = (await manifestRes.json()) as WebManifest;
    const startUrl = manifest.start_url ?? '/';

    await page.goto(startUrl, { waitUntil: 'domcontentloaded' });
    const pathname = new URL(page.url()).pathname;
    expect([ROUTES.home, ROUTES.portaria]).toContain(pathname);

    await expect(page.getByTestId(TEST_IDS.NAV_PORTARIA)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.OFFLINE_INDICATOR)).toBeVisible();
    await assertNoAuthPrompt(page);
  });

  // ---------------------------------------------------------------------------
  // F-04: Offline Service Worker + Local AI Models
  // ---------------------------------------------------------------------------

  test('[F-04][Tier 1] Service Worker registers, activates, and claims page control on initial load', async () => {
    const handle = await launchOfflineReadyContext(undefined, {
      goOffline: false,
    });
    try {
      expect(handle.serviceWorkerUrl).toMatch(/\/sw\.js$/);
      const swState = await handle.page.evaluate(async () => {
        const reg = await navigator.serviceWorker.ready;
        return {
          activeState: reg.active?.state ?? null,
          hasController: navigator.serviceWorker.controller !== null,
        };
      });

      expect(swState.activeState).toBe('activated');
      expect(swState.hasController).toBe(true);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-04][Tier 1] Workbox precaches shell, manifest, bundles, icons, and all 6 local AI model files', async () => {
    const handle = await launchOfflineReadyContext(undefined, {
      goOffline: false,
    });
    try {
      const cachedPathnames = await handle.page.evaluate(async () => {
        const names = await caches.keys();
        const paths = new Set<string>();
        for (const name of names) {
          const cache = await caches.open(name);
          const keys = await cache.keys();
          for (const req of keys) {
            paths.add(new URL(req.url).pathname);
          }
        }
        return Array.from(paths);
      });

      expect(
        cachedPathnames.some((p) => p === '/' || p.endsWith('/index.html')),
      ).toBe(true);
      expect(cachedPathnames).toContain('/manifest.webmanifest');
      expect(
        cachedPathnames.some((p) => /^\/assets\/[^/]+\.js$/.test(p)),
      ).toBe(true);
      expect(
        cachedPathnames.some((p) => /^\/assets\/[^/]+\.css$/.test(p)),
      ).toBe(true);
      expect(cachedPathnames).toContain('/icons/icon-192.png');
      expect(cachedPathnames).toContain('/icons/icon-512.png');

      for (const model of REQUIRED_MODELS) {
        expect(cachedPathnames).toContain(`/models/${model}`);
      }
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-04][Tier 1] Offline reload via Service Worker cache renders interactive AppShell and Modo Offline badge', async () => {
    const handle = await launchOfflineReadyContext(undefined, {
      goOffline: true,
    });
    try {
      const pageErrors: string[] = [];
      handle.page.on('pageerror', (err) => pageErrors.push(err.message));

      const isOnline = await handle.page.evaluate(() => navigator.onLine);
      expect(isOnline).toBe(false);

      await expect(handle.page.getByTestId(TEST_IDS.NAV_PORTARIA)).toBeVisible();
      await expect(
        handle.page.getByTestId(TEST_IDS.OFFLINE_INDICATOR),
      ).toContainText(/Modo Offline/i);

      await handle.page.getByTestId(TEST_IDS.NAV_ALUNOS).click();
      expect(new URL(handle.page.url()).pathname).toBe(ROUTES.alunos);
      await expect(handle.page.getByTestId(TEST_IDS.NAV_ALUNOS)).toBeVisible();

      expect(pageErrors).toEqual([]);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-04][Tier 1] All 5 operational routes navigate via UI and survive direct offline reload via navigateFallback', async () => {
    const handle = await launchOfflineReadyContext(undefined, {
      goOffline: true,
    });
    try {
      const navPairs: Array<{ testId: string; route: AppRoute }> = [
        { testId: TEST_IDS.NAV_PORTARIA, route: ROUTES.portaria },
        { testId: TEST_IDS.NAV_REFEITORIO, route: ROUTES.refeitorio },
        { testId: TEST_IDS.NAV_COZINHA, route: ROUTES.cozinha },
        { testId: TEST_IDS.NAV_ALUNOS, route: ROUTES.alunos },
        { testId: TEST_IDS.NAV_DADOS, route: ROUTES.dados },
      ];

      for (const pair of navPairs) {
        await handle.page.getByTestId(pair.testId).click();
        expect(new URL(handle.page.url()).pathname).toBe(pair.route);
        await assertNoAuthPrompt(handle.page);
      }

      await handle.page.goto(ROUTES.cozinha, { waitUntil: 'domcontentloaded' });
      await handle.page.reload({ waitUntil: 'domcontentloaded' });

      expect(new URL(handle.page.url()).pathname).toBe(ROUTES.cozinha);
      await expect(handle.page.getByTestId(TEST_IDS.NAV_COZINHA)).toBeVisible();
      await expect(
        handle.page.getByTestId(TEST_IDS.OFFLINE_INDICATOR),
      ).toContainText(/Modo Offline/i);
      await assertNoAuthPrompt(handle.page);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-04][Tier 1] Local AI model manifests reference valid same-origin shards and load with zero external network requests', async () => {
    const handle = await launchOfflineReadyContext(undefined, {
      goOffline: false,
    });
    const networkAudit = attachExternalNetworkAudit(handle.page);
    try {
      const manifestNames = REQUIRED_MODELS.filter((name) =>
        name.endsWith('-weights_manifest.json'),
      );
      expect(manifestNames).toHaveLength(3);

      for (const manifestName of manifestNames) {
        const res = await handle.page.request.get(`/models/${manifestName}`);
        expect(res.status()).toBe(200);
        const groups = (await res.json()) as Array<{
          paths?: string[];
          weights?: unknown[];
        }>;
        expect(Array.isArray(groups)).toBe(true);
        expect(groups.length).toBeGreaterThan(0);

        for (const group of groups) {
          for (const shardRel of group.paths ?? []) {
            expect(shardRel).not.toMatch(/^https?:\/\//i);
            const shardRes = await handle.page.request.get(
              `/models/${shardRel}`,
            );
            expect(shardRes.status()).toBe(200);
            const shardBuf = await shardRes.body();
            const diskBytes = fs.statSync(
              path.join(PUBLIC_MODELS_DIR, shardRel),
            ).size;
            expect(shardBuf.byteLength).toBe(diskBytes);
          }
        }
      }

      networkAudit.assertZeroExternalRequests();
    } finally {
      networkAudit.detach();
      await handle.cleanup();
    }
  });

  // ---------------------------------------------------------------------------
  // F-05: Mobile-First & Totem Responsive UI
  // ---------------------------------------------------------------------------

  test('[F-05][Tier 1] Mobile handheld viewport (390x844) displays all 5 routes with zero horizontal overflow', async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORTS.MOBILE_PORTRAIT);

    for (const route of OPERATIONAL_ROUTES) {
      await navigateOpenRoute(page, route);
      await expect(page.locator('nav')).toBeVisible();
      await expect(page.locator('main')).toBeVisible();
      await assertNoHorizontalOverflow(page);
    }
  });

  test('[F-05][Tier 1] Tablet totem viewport (768x1024) displays all 5 routes with zero overflow and >= 44px nav targets', async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORTS.TABLET_TOTEM);

    for (const route of OPERATIONAL_ROUTES) {
      await navigateOpenRoute(page, route);
      await assertNoHorizontalOverflow(page);
      for (const navId of NAV_TEST_IDS) {
        await assertMinTouchTarget(page.getByTestId(navId), 44);
      }
    }
  });

  test('[F-05][Tier 1] Desktop viewport (1280x800) displays top navigation bar and switches all 5 routes cleanly', async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORTS.DESKTOP);
    await navigateOpenRoute(page, ROUTES.portaria);

    const navBox = await page.locator('nav').boundingBox();
    const mainBox = await page.locator('main').boundingBox();
    expect(navBox).not.toBeNull();
    expect(mainBox).not.toBeNull();
    if (navBox && mainBox) {
      expect(navBox.y).toBeLessThan(mainBox.y);
    }

    const navSteps: Array<{ testId: string; route: AppRoute }> = [
      { testId: TEST_IDS.NAV_REFEITORIO, route: ROUTES.refeitorio },
      { testId: TEST_IDS.NAV_COZINHA, route: ROUTES.cozinha },
      { testId: TEST_IDS.NAV_ALUNOS, route: ROUTES.alunos },
      { testId: TEST_IDS.NAV_DADOS, route: ROUTES.dados },
      { testId: TEST_IDS.NAV_PORTARIA, route: ROUTES.portaria },
    ];

    for (const step of navSteps) {
      await page.getByTestId(step.testId).click();
      expect(new URL(page.url()).pathname).toBe(step.route);
      await assertNoHorizontalOverflow(page);
    }
  });

  test('[F-05][Tier 1] Navigation controls and visible page-level interactive controls meet >= 44px touch targets on 390x844', async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORTS.MOBILE_PORTRAIT);

    await navigateOpenRoute(page, ROUTES.portaria);
    for (const navId of NAV_TEST_IDS) {
      await assertMinTouchTarget(page.getByTestId(navId), 44);
    }

    const routeControls: Array<{ route: AppRoute; testIds: string[] }> = [
      {
        route: ROUTES.portaria,
        testIds: [TEST_IDS.PORTARIA_SHIFT_SELECT, TEST_IDS.PORTARIA_SEARCH_INPUT],
      },
      {
        route: ROUTES.cozinha,
        testIds: [TEST_IDS.COZINHA_DATE_INPUT, TEST_IDS.COZINHA_SHIFT_FILTER],
      },
      {
        route: ROUTES.alunos,
        testIds: [TEST_IDS.ALUNO_FORM_NAME, TEST_IDS.ALUNO_SAVE_BTN],
      },
      {
        route: ROUTES.dados,
        testIds: [TEST_IDS.DADOS_EXPORT_BTN, TEST_IDS.DADOS_SAVE_SETTINGS],
      },
    ];

    for (const entry of routeControls) {
      await navigateOpenRoute(page, entry.route);
      for (const testId of entry.testIds) {
        const control = page.getByTestId(testId);
        await expect(control).toBeVisible();
        await assertMinTouchTarget(control, 44);
      }
    }
  });

  test('[F-05][Tier 1] Portuguese (pt-BR) labels and non-blocking offline status badge never obscure nav or main content', async ({
    page,
    context,
  }) => {
    await page.setViewportSize(VIEWPORTS.MOBILE_PORTRAIT);
    await navigateOpenRoute(page, ROUTES.portaria);

    const htmlLang = await page.evaluate(() =>
      document.documentElement.getAttribute('lang'),
    );
    expect(htmlLang).toBe('pt-BR');

    await expect(page.getByTestId(TEST_IDS.NAV_PORTARIA)).toContainText(
      /Portaria/i,
    );
    await expect(page.getByTestId(TEST_IDS.NAV_REFEITORIO)).toContainText(
      /Refeitório/i,
    );
    await expect(page.getByTestId(TEST_IDS.NAV_COZINHA)).toContainText(
      /Cozinha/i,
    );
    await expect(page.getByTestId(TEST_IDS.NAV_ALUNOS)).toContainText(
      /Alunos/i,
    );
    await expect(page.getByTestId(TEST_IDS.NAV_DADOS)).toContainText(/Dados/i);

    const badge = page.getByTestId(TEST_IDS.OFFLINE_INDICATOR);
    await expect(badge).toContainText(/Online/i);

    await context.setOffline(true);
    await expect(badge).toContainText(/Modo Offline/i);

    const badgeBox = await badge.boundingBox();
    const mainBox = await page.locator('main').boundingBox();
    expect(badgeBox).not.toBeNull();
    expect(mainBox).not.toBeNull();

    if (badgeBox && mainBox) {
      expect(badgeBox.y + badgeBox.height).toBeLessThanOrEqual(mainBox.y + 1);
      for (const navId of NAV_TEST_IDS) {
        const navBox = await page.getByTestId(navId).boundingBox();
        expect(navBox).not.toBeNull();
        if (navBox) {
          const overlaps =
            badgeBox.x < navBox.x + navBox.width &&
            badgeBox.x + badgeBox.width > navBox.x &&
            badgeBox.y < navBox.y + navBox.height &&
            badgeBox.y + badgeBox.height > navBox.y;
          expect(overlaps).toBe(false);
        }
      }
    }

    await context.setOffline(false);
    await expect(badge).toContainText(/Online/i);
  });
});
