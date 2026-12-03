import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const distDir = path.join(projectRoot, 'dist');

const REQUIRED_MODELS = [
  'tiny_face_detector_model-weights_manifest.json',
  'tiny_face_detector_model.bin',
  'face_landmark_68_tiny_model-weights_manifest.json',
  'face_landmark_68_tiny_model.bin',
  'face_recognition_model-weights_manifest.json',
  'face_recognition_model.bin',
];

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
];

const BENIGN_EXACT_URLS = new Set([
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1999/xhtml',
  'http://www.w3.org/1998/Math/MathML',
  'http://www.w3.org/1999/xlink',
  'http://www.w3.org/XML/1998/namespace',
  'https://reactjs.org/docs/error-decoder.html',
  'https://reactrouter.com/en/main/routers/picking-a-router',
  // Verified static non-network doc/error/shader strings emitted by @vladmandic/face-api
  'https://emscripten.org/docs/porting/pthreads.html#blocking-on-the-main-browser-thread',
  'https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API',
  'https://github.com/tensorflow/tfjs/issues',
  'https://github.com/tensorflow/tfjs-node',
  'https://www.shadertoy.com/view/4djSRW',
  'https://github.com/tensorflow/tfjs/issues/1735',
  'https://github.com/tensorflow/tfjs/issues/5447',
  'https://arxiv.org/abs/1706.02515',
  'https://github.com/tensorflow/tfjs/blob/master/tfjs-backend-wasm/README.md#using-bundlers',
]);

function stripTrailingPunctuation(rawUrl) {
  return rawUrl.trim().replace(/[.,;!?]+$/, '');
}

export function isBenignUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const cleanUrl = stripTrailingPunctuation(rawUrl);
  if (!cleanUrl) return false;

  let parsed;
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

export function isBenignWsUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const cleanUrl = stripTrailingPunctuation(rawUrl);
  if (!cleanUrl) return false;

  let parsed;
  try {
    parsed = new URL(cleanUrl);
  } catch {
    return false;
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return false;
  }

  return (
    (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') &&
    parsed.hostname === 'localhost'
  );
}

function fail(msg) {
  throw new Error(`[verify-build] FAIL: ${msg}`);
}

function assert(cond, msg) {
  if (!cond) fail(msg);
}

function stripTomlComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== '\\') inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble) return line.slice(0, i);
  }
  return line;
}

function parseTomlValue(raw) {
  const val = raw.trim();
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    return val.slice(1, -1);
  }
  if (val === 'true') return true;
  if (val === 'false') return false;
  if (/^\d+$/.test(val)) return Number(val);
  return val;
}

function parseNetlifyToml(content) {
  const root = { build: {}, redirects: [], headers: [] };
  let currentSection = null;
  let currentItem = null;
  let inHeaderValues = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;

    if (line === '[build]') {
      currentSection = 'build';
      currentItem = root.build;
      inHeaderValues = false;
    } else if (line === '[[redirects]]') {
      currentSection = 'redirects';
      currentItem = {};
      root.redirects.push(currentItem);
      inHeaderValues = false;
    } else if (line === '[[headers]]') {
      currentSection = 'headers';
      currentItem = { values: {} };
      root.headers.push(currentItem);
      inHeaderValues = false;
    } else if (line === '[headers.values]' && currentSection === 'headers' && currentItem) {
      inHeaderValues = true;
    } else if (line.startsWith('[')) {
      currentSection = 'other';
      currentItem = null;
      inHeaderValues = false;
    } else {
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1 || !currentItem) continue;
      const key = line.slice(0, eqIdx).trim().replace(/^["']|["']$/g, '');
      const value = parseTomlValue(line.slice(eqIdx + 1));
      if (currentSection === 'headers' && inHeaderValues) {
        currentItem.values[key] = value;
      } else {
        currentItem[key] = value;
      }
    }
  }
  return root;
}

function verifyNetlifyToml() {
  const tomlPath = path.join(projectRoot, 'netlify.toml');
  assert(fs.existsSync(tomlPath), 'netlify.toml not found');
  const parsed = parseNetlifyToml(fs.readFileSync(tomlPath, 'utf8'));

  assert(
    parsed.build.publish === 'dist',
    `netlify.toml [build].publish must be "dist", got "${parsed.build.publish}"`,
  );
  assert(
    typeof parsed.build.command === 'string' && parsed.build.command.includes('npm run build'),
    'netlify.toml [build].command must invoke "npm run build"',
  );

  const spaRedirect = parsed.redirects.find(
    (r) => r.from === '/*' && r.to === '/index.html' && r.status === 200,
  );
  assert(Boolean(spaRedirect), 'netlify.toml missing SPA [[redirects]] /* -> /index.html (200)');
  assert(spaRedirect.force !== true, 'netlify.toml SPA redirect must NOT set force = true');

  const globalHeaders = parsed.headers.find((h) => h.for === '/*')?.values ?? {};
  const pp = String(globalHeaders['Permissions-Policy'] ?? '');
  assert(pp.includes('camera=(self)'), 'netlify.toml Permissions-Policy must include camera=(self)');
  assert(pp.includes('microphone=()'), 'netlify.toml Permissions-Policy must include microphone=()');
  assert(pp.includes('geolocation=()'), 'netlify.toml Permissions-Policy must include geolocation=()');

  for (const swPath of ['/sw.js', '/registerSW.js']) {
    const hdr = parsed.headers.find((h) => h.for === swPath)?.values ?? {};
    const cc = String(hdr['Cache-Control'] ?? '').toLowerCase();
    assert(
      cc.includes('no-cache') && cc.includes('no-store') && cc.includes('must-revalidate'),
      `netlify.toml header for ${swPath} must set Cache-Control: no-cache, no-store, must-revalidate`,
    );
  }
}

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  const magic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < magic.length; i += 1) {
    if (buf[i] !== magic[i]) fail(`Invalid PNG signature: ${filePath}`);
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height };
}

function verifyManifestAndIcons() {
  const manifestPath = path.join(distDir, 'manifest.webmanifest');
  assert(fs.existsSync(manifestPath), 'dist/manifest.webmanifest missing');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert(String(manifest.lang).toLowerCase() === 'pt-br', `manifest.lang must be pt-BR, got ${manifest.lang}`);
  assert(manifest.display === 'standalone', `manifest.display must be standalone, got ${manifest.display}`);
  assert(typeof manifest.name === 'string' && manifest.name.trim().length > 0, 'manifest.name missing');
  assert(typeof manifest.short_name === 'string' && manifest.short_name.trim().length > 0, 'manifest.short_name missing');
  assert(typeof manifest.start_url === 'string' && manifest.start_url.trim().length > 0, 'manifest.start_url missing');
  assert(Array.isArray(manifest.icons) && manifest.icons.length >= 2, 'manifest.icons incomplete');

  let has192 = false;
  let has512 = false;
  let hasMaskable = false;

  for (const icon of manifest.icons) {
    assert(typeof icon.src === 'string' && icon.src.length > 0, 'manifest icon missing src');
    const relSrc = icon.src.replace(/^\/+/, '').split(/[?#]/)[0];
    const iconDiskPath = path.join(distDir, relSrc);
    assert(fs.existsSync(iconDiskPath), `Manifest icon missing in dist: ${relSrc}`);
    assert(fs.statSync(iconDiskPath).size > 0, `Manifest icon is empty: ${relSrc}`);

    if (icon.type === 'image/png' || relSrc.endsWith('.png')) {
      const { width, height } = readPngDimensions(iconDiskPath);
      const declaredSizes = String(icon.sizes ?? '').split(/\s+/);
      if (declaredSizes.includes('192x192')) {
        assert(width === 192 && height === 192, `Icon ${relSrc} dimensions ${width}x${height} != 192x192`);
        has192 = true;
      }
      if (declaredSizes.includes('512x512')) {
        assert(width === 512 && height === 512, `Icon ${relSrc} dimensions ${width}x${height} != 512x512`);
        has512 = true;
      }
    }
    if (String(icon.purpose ?? '').split(/\s+/).includes('maskable')) {
      hasMaskable = true;
    }
  }

  assert(has192, 'manifest.icons missing valid 192x192 PNG icon');
  assert(has512, 'manifest.icons missing valid 512x512 PNG icon');
  assert(hasMaskable, 'manifest.icons missing maskable icon');
}

function stripJsComments(source) {
  let out = '';
  let i = 0;
  let state = 'code'; // 'code' | 'single' | 'double' | 'template' | 'regex' | 'line_comment' | 'block_comment'
  let inRegexClass = false;
  let lastNonWs = '';

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (state === 'code') {
      if (ch === '/' && next === '/') {
        state = 'line_comment';
        i += 2;
        continue;
      }
      if (ch === '/' && next === '*') {
        state = 'block_comment';
        i += 2;
        continue;
      }
      if (ch === "'") {
        state = 'single';
        out += ch;
        lastNonWs = ch;
        i += 1;
        continue;
      }
      if (ch === '"') {
        state = 'double';
        out += ch;
        lastNonWs = ch;
        i += 1;
        continue;
      }
      if (ch === '`') {
        state = 'template';
        out += ch;
        lastNonWs = ch;
        i += 1;
        continue;
      }
      if (ch === '/' && (lastNonWs === '' || '([,=!:&|?{};'.includes(lastNonWs))) {
        state = 'regex';
        inRegexClass = false;
        out += ch;
        lastNonWs = ch;
        i += 1;
        continue;
      }
      out += ch;
      if (!/\s/.test(ch)) {
        lastNonWs = ch;
      }
      i += 1;
    } else if (state === 'line_comment') {
      if (ch === '\n' || ch === '\r') {
        state = 'code';
        out += ch;
      }
      i += 1;
    } else if (state === 'block_comment') {
      if (ch === '*' && next === '/') {
        state = 'code';
        out += ' ';
        i += 2;
        continue;
      }
      i += 1;
    } else if (state === 'single' || state === 'double' || state === 'template') {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += source[i + 1];
        i += 2;
        continue;
      }
      if (
        (state === 'single' && ch === "'") ||
        (state === 'double' && ch === '"') ||
        (state === 'template' && ch === '`')
      ) {
        state = 'code';
      }
      i += 1;
    } else if (state === 'regex') {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += source[i + 1];
        i += 2;
        continue;
      }
      if (ch === '[') {
        inRegexClass = true;
      } else if (ch === ']' && inRegexClass) {
        inRegexClass = false;
      } else if (ch === '/' && !inRegexClass) {
        state = 'code';
      }
      i += 1;
    }
  }

  return out;
}

function extractPrecacheEntries(swContent) {
  const codeOnly = stripJsComments(swContent);
  const match = /\bprecacheAndRoute\s*\(\s*\[/.exec(codeOnly);
  if (!match) {
    return null;
  }

  const arrayStart = match.index + match[0].length - 1;
  let depth = 0;
  let quote = null;
  let arrayEnd = -1;

  for (let i = arrayStart; i < codeOnly.length; i += 1) {
    const ch = codeOnly[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        arrayEnd = i;
        break;
      }
    }
  }

  if (arrayEnd === -1) {
    return null;
  }

  const arrayBlock = codeOnly.slice(arrayStart, arrayEnd + 1);
  const urls = [];
  const objUrlRe = /\burl\s*:\s*["']([^"']+)["']/g;
  let m;
  while ((m = objUrlRe.exec(arrayBlock)) !== null) {
    urls.push(m[1].replace(/^\/+/, ''));
  }

  if (urls.length === 0 && !/\burl\s*:/.test(arrayBlock)) {
    const strRe = /["']([^"']+)["']/g;
    while ((m = strRe.exec(arrayBlock)) !== null) {
      urls.push(m[1].replace(/^\/+/, ''));
    }
  }

  return urls;
}

function verifyServiceWorkerAndModels() {
  const indexHtmlPath = path.join(distDir, 'index.html');
  const swPath = path.join(distDir, 'sw.js');
  const registerSwPath = path.join(distDir, 'registerSW.js');

  assert(fs.existsSync(indexHtmlPath), 'dist/index.html missing');
  assert(fs.existsSync(swPath), 'dist/sw.js missing');
  assert(fs.existsSync(registerSwPath), 'dist/registerSW.js missing');

  const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
  assert(indexHtml.includes('manifest.webmanifest'), 'dist/index.html missing manifest.webmanifest link');
  assert(indexHtml.includes('registerSW.js'), 'dist/index.html missing registerSW.js script');

  const swContent = fs.readFileSync(swPath, 'utf8');
  const precacheUrls = extractPrecacheEntries(swContent);
  assert(
    Array.isArray(precacheUrls),
    'dist/sw.js missing valid precacheAndRoute([...]) array block',
  );

  const precacheSet = new Set(precacheUrls);
  assert(
    precacheSet.has('index.html'),
    'dist/sw.js precacheAndRoute([...]) missing index.html',
  );
  assert(
    precacheUrls.some((u) => /^assets\/[^/]+\.js$/.test(u)),
    'dist/sw.js precacheAndRoute([...]) missing JS asset',
  );
  assert(
    precacheUrls.some((u) => /^assets\/[^/]+\.css$/.test(u)),
    'dist/sw.js precacheAndRoute([...]) missing CSS asset',
  );

  for (const modelFile of REQUIRED_MODELS) {
    const modelDiskPath = path.join(distDir, 'models', modelFile);
    assert(fs.existsSync(modelDiskPath), `Missing model in dist/models: ${modelFile}`);
    assert(fs.statSync(modelDiskPath).size > 0, `Empty model file in dist/models: ${modelFile}`);
    assert(
      precacheSet.has(`models/${modelFile}`),
      `dist/sw.js precacheAndRoute([...]) missing models/${modelFile}`,
    );
  }
}

function verifyZeroExternalUrls() {
  const indexHtml = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
  assert(
    !/<(script|link)[^>]+(src|href)=["'](?:https?:)?\/\//i.test(indexHtml),
    'dist/index.html contains external http(s) or protocol-relative script/link tag',
  );

  const assetsDir = path.join(distDir, 'assets');
  assert(fs.existsSync(assetsDir), 'dist/assets directory missing');
  const allAssets = fs.readdirSync(assetsDir);
  const jsFiles = allAssets.filter((f) => f.endsWith('.js'));
  const scanFiles = allAssets.filter((f) => f.endsWith('.js') || f.endsWith('.css'));
  assert(jsFiles.length > 0, 'No JS bundles found in dist/assets');

  for (const file of scanFiles) {
    const fullPath = path.join(assetsDir, file);
    const content = fs.readFileSync(fullPath, 'utf8');
    const lower = content.toLowerCase();

    for (const host of FORBIDDEN_HOST_PATTERNS) {
      assert(!lower.includes(host), `Forbidden external host "${host}" found in dist/assets/${file}`);
    }

    assert(
      !/\bfetch\s*\(\s*["'`](?:https?:)?\/\//i.test(content),
      `External literal fetch("http..." or "//...") found in dist/assets/${file}`,
    );

    assert(
      !/\bWebSocket\s*\(\s*["'`](?:wss?:)?\/\//i.test(content),
      `External literal WebSocket("ws..." or "//...") found in dist/assets/${file}`,
    );

    assert(
      !/\burl\s*\(\s*["'`]?\/\//i.test(content),
      `Protocol-relative url(//...) found in dist/assets/${file}`,
    );

    if (file.endsWith('.css')) {
      assert(
        !/@import\s+(?:url\s*\(\s*)?["']?(?:(?:https?:)?\/\/)/i.test(content),
        `External CSS @import found in dist/assets/${file}`,
      );
    }

    const httpMatches = content.match(/https?:\/\/[^\s"'`<>\\)]+/gi) ?? [];
    for (const url of httpMatches) {
      assert(
        isBenignUrl(url),
        `Unexpected external URL "${url}" in dist/assets/${file} (audit before allowing)`,
      );
    }

    const wsMatches = content.match(/wss?:\/\/[^\s"'`<>\\)]+/gi) ?? [];
    for (const url of wsMatches) {
      assert(
        isBenignWsUrl(url),
        `Unexpected external WebSocket URL "${url}" in dist/assets/${file} (audit before allowing)`,
      );
    }
  }
}

export function main() {
  assert(fs.existsSync(distDir), 'dist/ directory not found; run "npm.cmd run build" first');
  verifyNetlifyToml();
  verifyManifestAndIcons();
  verifyServiceWorkerAndModels();
  verifyZeroExternalUrls();
  console.log(
    '[verify-build] PASS: netlify.toml, manifest/icons, sw.js precache (6 models), and zero-CDN bundle scan verified.',
  );
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  (process.platform === 'win32'
    ? path.resolve(process.argv[1]).toLowerCase() === __filename.toLowerCase()
    : path.resolve(process.argv[1]) === __filename);

if (isDirectRun) {
  main();
}
