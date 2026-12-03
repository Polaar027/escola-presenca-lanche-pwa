import { getStore } from '@netlify/blobs';
import type { Context } from '@netlify/functions';

/**
 * Zero-Knowledge E2EE School Device Sync & 6-Digit Pairing Function.
 *
 * Security & LGPD properties:
 * 1. Each device writes ONLY to its own encrypted slot: `rooms/<roomId>/devices/<deviceId>`
 *    -> eliminates last-write-wins overwrites between Portaria, Refeitório, Cantina & Coordenação.
 * 2. All payloads are AES-256-GCM ciphertext encrypted on-device before upload.
 *    -> Netlify Blobs never receives plaintext student names or 128D biometric descriptors.
 * 3. Short-lived 6-digit pairing tickets (`pairing/<code>`) hold only PBKDF2+AES-GCM wrapped keys
 *    and automatically expire after 10 minutes.
 */

const STORE_NAME = 'escola-e2ee-sync-v1';
const PAIRING_TTL_MS = 10 * 60 * 1000; // 10 minutes

const ROOM_ID_RE = /^[a-f0-9]{16,64}$/;
const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;
const CODE_RE = /^\d{6}$/;

interface StoredDeviceRecord {
  deviceId: string;
  deviceName: string;
  role: string;
  updatedAt: string;
  ciphertext: string;
}

interface StoredPairingRecord {
  code: string;
  wrappedSecret: Record<string, unknown>;
  createdAt: string;
  expiresAt: number;
}

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-cache, no-store, must-revalidate',
};

function sanitizeText(val: unknown, fallback: string, maxLen = 80): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  return trimmed ? trimmed.slice(0, maxLen) : fallback;
}

export default async (req: Request, _context: Context) => {
  const store = getStore({ name: STORE_NAME, consistency: 'strong' });
  const url = new URL(req.url);

  if (req.method === 'GET') {
    // 1. Resolve a 6-digit pairing ticket
    const pairingCode = url.searchParams.get('pairingCode')?.trim();
    if (pairingCode !== undefined) {
      if (!CODE_RE.test(pairingCode)) {
        return Response.json(
          { ok: false, error: 'Código de pareamento inválido (use 6 dígitos).' },
          { status: 400, headers: NO_CACHE_HEADERS },
        );
      }

      const key = `pairing/${pairingCode}`;
      const record = (await store.get(key, {
        type: 'json',
        consistency: 'strong',
      })) as StoredPairingRecord | null;

      if (!record) {
        return Response.json(
          { ok: false, error: 'Código não encontrado ou já expirado.' },
          { status: 404, headers: NO_CACHE_HEADERS },
        );
      }

      if (typeof record.expiresAt === 'number' && record.expiresAt < Date.now()) {
        await store.delete(key);
        return Response.json(
          { ok: false, error: 'Código expirado. Gere um novo código na Coordenação.' },
          { status: 410, headers: NO_CACHE_HEADERS },
        );
      }

      return Response.json(
        {
          ok: true,
          code: record.code,
          wrappedSecret: record.wrappedSecret,
          expiresAt: new Date(record.expiresAt).toISOString(),
        },
        { headers: NO_CACHE_HEADERS },
      );
    }

    // 2. List & pull encrypted peer device snapshots for a room
    const roomId = url.searchParams.get('roomId')?.trim() ?? '';
    const excludeDeviceId = url.searchParams.get('excludeDeviceId')?.trim() ?? '';
    const knownParam = url.searchParams.get('knownEtags')?.trim() ?? '';

    if (!ROOM_ID_RE.test(roomId)) {
      return Response.json(
        { ok: false, error: 'roomId inválido.' },
        { status: 400, headers: NO_CACHE_HEADERS },
      );
    }

    // Optional map of deviceId -> last seen etag to skip unchanged ciphertexts
    const knownEtags = new Map<string, string>();
    if (knownParam) {
      for (const pair of knownParam.split(',')) {
        const sep = pair.indexOf(':');
        if (sep > 0) {
          knownEtags.set(pair.slice(0, sep), pair.slice(sep + 1));
        }
      }
    }

    const prefix = `rooms/${roomId}/devices/`;
    const { blobs } = await store.list({ prefix });

    const devices: Array<{
      deviceId: string;
      deviceName: string;
      role: string;
      updatedAt: string;
      etag: string;
      unchanged?: boolean;
      ciphertext?: string;
    }> = [];

    for (const blob of blobs) {
      const deviceId = blob.key.slice(prefix.length);
      if (!deviceId) continue;

      const isSelf = excludeDeviceId !== '' && deviceId === excludeDeviceId;
      const cachedEtag = knownEtags.get(deviceId);

      // If caller already has this exact etag, only fetch lightweight metadata
      if (!isSelf && cachedEtag && cachedEtag === blob.etag) {
        const meta = await store.getMetadata(blob.key, {
          consistency: 'strong',
        });
        if (meta) {
          devices.push({
            deviceId,
            deviceName: sanitizeText(meta.metadata?.deviceName, deviceId),
            role: sanitizeText(meta.metadata?.role, 'portaria', 32),
            updatedAt: sanitizeText(meta.metadata?.updatedAt, ''),
            etag: blob.etag,
            unchanged: true,
          });
          continue;
        }
      }

      if (isSelf) {
        const meta = await store.getMetadata(blob.key, {
          consistency: 'strong',
        });
        if (meta) {
          devices.push({
            deviceId,
            deviceName: sanitizeText(meta.metadata?.deviceName, deviceId),
            role: sanitizeText(meta.metadata?.role, 'portaria', 32),
            updatedAt: sanitizeText(meta.metadata?.updatedAt, ''),
            etag: blob.etag,
            unchanged: true,
          });
        }
        continue;
      }

      const entry = (await store.get(blob.key, {
        type: 'json',
        consistency: 'strong',
      })) as StoredDeviceRecord | null;

      if (!entry || typeof entry.ciphertext !== 'string') continue;

      devices.push({
        deviceId: entry.deviceId,
        deviceName: entry.deviceName,
        role: entry.role,
        updatedAt: entry.updatedAt,
        etag: blob.etag,
        ciphertext: entry.ciphertext,
      });
    }

    return Response.json(
      {
        ok: true,
        roomId,
        serverTime: new Date().toISOString(),
        devices,
      },
      { headers: NO_CACHE_HEADERS },
    );
  }

  if (req.method === 'POST') {
    const body = (await req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    if (!body || typeof body !== 'object') {
      return Response.json(
        { ok: false, error: 'Payload JSON inválido.' },
        { status: 400, headers: NO_CACHE_HEADERS },
      );
    }

    const action = typeof body.action === 'string' ? body.action : '';

    // Action A: Create a 6-digit temporary pairing ticket (10-min TTL)
    if (action === 'create_pairing') {
      const code = typeof body.code === 'string' ? body.code.trim() : '';
      const wrappedSecret = body.wrappedSecret as
        | Record<string, unknown>
        | undefined;

      if (!CODE_RE.test(code)) {
        return Response.json(
          { ok: false, error: 'Código deve ter 6 dígitos numéricos.' },
          { status: 400, headers: NO_CACHE_HEADERS },
        );
      }
      if (!wrappedSecret || typeof wrappedSecret !== 'object') {
        return Response.json(
          { ok: false, error: 'Pacote wrappedSecret ausente.' },
          { status: 400, headers: NO_CACHE_HEADERS },
        );
      }

      const expiresAt = Date.now() + PAIRING_TTL_MS;
      const record: StoredPairingRecord = {
        code,
        wrappedSecret,
        createdAt: new Date().toISOString(),
        expiresAt,
      };

      await store.setJSON(`pairing/${code}`, record, {
        metadata: { expiresAt },
      });

      return Response.json(
        {
          ok: true,
          code,
          expiresAt: new Date(expiresAt).toISOString(),
        },
        { headers: NO_CACHE_HEADERS },
      );
    }

    // Action B: Push an encrypted per-device snapshot (Zero-Knowledge E2EE)
    if (action === 'push') {
      const roomId = typeof body.roomId === 'string' ? body.roomId.trim() : '';
      const deviceId =
        typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
      const deviceName = sanitizeText(body.deviceName, 'Aparelho Escolar');
      const role = sanitizeText(body.role, 'portaria', 32);
      const ciphertext =
        typeof body.ciphertext === 'string' ? body.ciphertext.trim() : '';

      if (!ROOM_ID_RE.test(roomId)) {
        return Response.json(
          { ok: false, error: 'roomId inválido.' },
          { status: 400, headers: NO_CACHE_HEADERS },
        );
      }
      if (!DEVICE_ID_RE.test(deviceId)) {
        return Response.json(
          { ok: false, error: 'deviceId inválido.' },
          { status: 400, headers: NO_CACHE_HEADERS },
        );
      }
      if (!ciphertext || ciphertext.length < 16) {
        return Response.json(
          { ok: false, error: 'ciphertext criptografado ausente.' },
          { status: 400, headers: NO_CACHE_HEADERS },
        );
      }

      const updatedAt = new Date().toISOString();
      const record: StoredDeviceRecord = {
        deviceId,
        deviceName,
        role,
        updatedAt,
        ciphertext,
      };

      const { etag } = await store.setJSON(
        `rooms/${roomId}/devices/${deviceId}`,
        record,
        {
          metadata: {
            deviceName,
            role,
            updatedAt,
          },
        },
      );

      return Response.json(
        {
          ok: true,
          deviceId,
          updatedAt,
          etag: etag ?? '',
        },
        { headers: NO_CACHE_HEADERS },
      );
    }

    // Action C: Revoke / remove a device slot from the room
    if (action === 'revoke_device') {
      const roomId = typeof body.roomId === 'string' ? body.roomId.trim() : '';
      const targetDeviceId =
        typeof body.targetDeviceId === 'string'
          ? body.targetDeviceId.trim()
          : '';

      if (!ROOM_ID_RE.test(roomId) || !DEVICE_ID_RE.test(targetDeviceId)) {
        return Response.json(
          { ok: false, error: 'Parâmetros inválidos para revogação.' },
          { status: 400, headers: NO_CACHE_HEADERS },
        );
      }

      await store.delete(`rooms/${roomId}/devices/${targetDeviceId}`);
      return Response.json({ ok: true }, { headers: NO_CACHE_HEADERS });
    }

    return Response.json(
      { ok: false, error: 'Ação desconhecida.' },
      { status: 400, headers: NO_CACHE_HEADERS },
    );
  }

  return Response.json(
    { ok: false, error: 'Método não permitido.' },
    { status: 405, headers: NO_CACHE_HEADERS },
  );
};
