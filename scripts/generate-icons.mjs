import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const iconsDir = path.join(projectRoot, 'public', 'icons');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const chunk = Buffer.alloc(4 + 4 + data.length + 4);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, 'ascii');
  data.copy(chunk, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  chunk.writeUInt32BE(crc, 8 + data.length);
  return chunk;
}

function encodePngRgba(width, height, rgba) {
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace

  const raw = Buffer.alloc(height * (1 + width * 4));
  const stride = width * 4;
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + stride);
    raw[rowStart] = 0; // filter type None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = makeChunk('IHDR', ihdrData);
  const idat = makeChunk('IDAT', deflateSync(raw, { level: 9 }));
  const iend = makeChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([PNG_SIGNATURE, ihdr, idat, iend]);
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / lenSq));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function sdRoundedRect(px, py, cx, cy, halfW, halfH, radius) {
  const dx = Math.abs(px - cx) - (halfW - radius);
  const dy = Math.abs(py - cy) - (halfH - radius);
  const outDist = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inDist = Math.min(Math.max(dx, dy), 0);
  return outDist + inDist - radius;
}

function blendPixel(buf, idx, r, g, b, alpha) {
  const a = Math.max(0, Math.min(1, alpha));
  if (a <= 0) return;
  const inv = 1 - a;
  buf[idx] = Math.round(buf[idx] * inv + r * a);
  buf[idx + 1] = Math.round(buf[idx + 1] * inv + g * a);
  buf[idx + 2] = Math.round(buf[idx + 2] * inv + b * a);
  buf[idx + 3] = Math.min(255, Math.round(buf[idx + 3] + (255 - buf[idx + 3]) * a));
}

function renderIcon(size, { maskable }) {
  const rgba = Buffer.alloc(size * size * 4);
  const cx = size / 2;
  const cy = size / 2;

  // Background #0f766e (deep teal)
  const bgR = 15;
  const bgG = 118;
  const bgB = 110;

  // Emblem scale: keep inside central 60% safe zone for maskable
  const emblemScale = maskable ? 0.54 : 0.68;
  const halfBadge = (size * emblemScale) / 2;
  const badgeRadius = size * emblemScale * 0.24;

  // Checkmark geometry inside badge
  const p1x = cx - halfBadge * 0.44;
  const p1y = cy + halfBadge * 0.04;
  const p2x = cx - halfBadge * 0.1;
  const p2y = cy + halfBadge * 0.36;
  const p3x = cx + halfBadge * 0.48;
  const p3y = cy - halfBadge * 0.3;
  const strokeHalf = Math.max(2, size * emblemScale * 0.095);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      const idx = (y * size + x) * 4;

      if (maskable) {
        rgba[idx] = bgR;
        rgba[idx + 1] = bgG;
        rgba[idx + 2] = bgB;
        rgba[idx + 3] = 255;
      } else {
        const bgDist = sdRoundedRect(px, py, cx, cy, size * 0.47, size * 0.47, size * 0.19);
        const bgAlpha = Math.max(0, Math.min(1, 0.5 - bgDist));
        rgba[idx] = bgR;
        rgba[idx + 1] = bgG;
        rgba[idx + 2] = bgB;
        rgba[idx + 3] = Math.round(bgAlpha * 255);
      }

      // White rounded badge in center
      const badgeDist = sdRoundedRect(px, py, cx, cy, halfBadge, halfBadge, badgeRadius);
      const badgeAlpha = Math.max(0, Math.min(1, 0.5 - badgeDist));
      if (badgeAlpha > 0) {
        blendPixel(rgba, idx, 255, 255, 255, badgeAlpha);
      }

      // Teal checkmark carved into the white badge
      const d1 = distToSegment(px, py, p1x, p1y, p2x, p2y) - strokeHalf;
      const d2 = distToSegment(px, py, p2x, p2y, p3x, p3y) - strokeHalf;
      const checkDist = Math.min(d1, d2);
      const checkAlpha = Math.max(0, Math.min(1, 0.5 - checkDist));
      if (checkAlpha > 0) {
        blendPixel(rgba, idx, bgR, bgG, bgB, checkAlpha);
      }
    }
  }

  return encodePngRgba(size, size, rgba);
}

function main() {
  fs.mkdirSync(iconsDir, { recursive: true });

  const specs = [
    { filename: 'icon-192.png', size: 192, maskable: false },
    { filename: 'icon-512.png', size: 512, maskable: false },
    { filename: 'icon-maskable-192.png', size: 192, maskable: true },
    { filename: 'icon-maskable-512.png', size: 512, maskable: true },
  ];

  for (const spec of specs) {
    const outPath = path.join(iconsDir, spec.filename);
    const png = renderIcon(spec.size, { maskable: spec.maskable });
    fs.writeFileSync(outPath, png);
    console.log(`[generate-icons] Generated ${spec.filename} (${spec.size}x${spec.size}, ${png.length} bytes)`);
  }
}

main();
