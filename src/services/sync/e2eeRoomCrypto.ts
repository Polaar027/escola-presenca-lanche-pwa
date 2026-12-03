/**
 * Zero-Knowledge End-to-End Encryption (E2EE) helpers for school device sync.
 * Uses exclusively the native Web Crypto API (AES-256-GCM + PBKDF2-SHA256 + SHA-256).
 * The server (Netlify Function / Blobs) NEVER receives the raw encryption key.
 */

export type SyncDeviceRole = 'coordenacao' | 'portaria' | 'refeitorio' | 'cantina';

export interface WrappedPairingSecret {
  version: 1;
  algorithm: 'AES-GCM-256';
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  saltBase64Url: string;
  ivBase64Url: string;
  ciphertextBase64Url: string;
}

export interface UnwrappedPairingPayload {
  secretKey: string;
  role: SyncDeviceRole;
  schoolLabel: string;
  createdAt: string;
}

const PAIRING_KDF_ITERATIONS = 120_000;

function getSubtle(): SubtleCrypto {
  if (
    typeof globalThis.crypto === 'undefined' ||
    !globalThis.crypto.subtle ||
    typeof globalThis.crypto.getRandomValues !== 'function'
  ) {
    throw new Error(
      'Web Crypto API indisponível neste navegador (HTTPS obrigatório para criptografia E2EE).',
    );
  }
  return globalThis.crypto.subtle;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(input: string): Uint8Array {
  const normalized = input.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padLength = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLength);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Generates a 256-bit cryptographically random school secret key (base64url).
 */
export function generateSchoolSecretKey(): string {
  getSubtle();
  const keyBytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(keyBytes);
  return bytesToBase64Url(keyBytes);
}

/**
 * Derives a one-way public room identifier from the secret key via SHA-256.
 * The server only sees this roomId and cannot reverse it to recover secretKey.
 */
export async function deriveRoomId(secretKeyBase64Url: string): Promise<string> {
  const subtle = getSubtle();
  const data = new TextEncoder().encode(`escola-e2ee-room-v1:${secretKeyBase64Url.trim()}`);
  const hashBuffer = await subtle.digest('SHA-256', toArrayBuffer(data));
  const hashBytes = new Uint8Array(hashBuffer);
  return Array.from(hashBytes.subarray(0, 16))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function importRawAesKey(secretKeyBase64Url: string): Promise<CryptoKey> {
  const subtle = getSubtle();
  const keyBytes = base64UrlToBytes(secretKeyBase64Url);
  if (keyBytes.byteLength !== 32) {
    throw new Error('Chave de criptografia da escola inválida.');
  }
  return subtle.importKey(
    'raw',
    toArrayBuffer(keyBytes),
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Encrypts a UTF-8 JSON payload using the school's 256-bit AES-GCM key.
 * Format: "<ivBase64Url>.<ciphertextBase64Url>"
 */
export async function encryptWithSchoolKey(
  plainText: string,
  secretKeyBase64Url: string,
): Promise<string> {
  const subtle = getSubtle();
  const key = await importRawAesKey(secretKeyBase64Url);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);

  const plainBytes = new TextEncoder().encode(plainText);
  const cipherBuffer = await subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(plainBytes),
  );

  return `${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(cipherBuffer))}`;
}

/**
 * Decrypts a payload previously created by encryptWithSchoolKey.
 */
export async function decryptWithSchoolKey(
  encodedPayload: string,
  secretKeyBase64Url: string,
): Promise<string> {
  const subtle = getSubtle();
  const parts = encodedPayload.trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error('Pacote criptografado em formato inválido.');
  }

  const key = await importRawAesKey(secretKeyBase64Url);
  const iv = base64UrlToBytes(parts[0]);
  const cipherBytes = base64UrlToBytes(parts[1]);

  try {
    const plainBuffer = await subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(cipherBytes),
    );
    return new TextDecoder().decode(plainBuffer);
  } catch {
    throw new Error(
      'Falha ao descriptografar os dados: chave da escola divergente ou pacote corrompido.',
    );
  }
}

export function normalizeSixDigitCode(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6);
}

export function formatSixDigitCode(code: string): string {
  const clean = normalizeSixDigitCode(code);
  if (clean.length <= 3) return clean;
  return `${clean.slice(0, 3)}-${clean.slice(3)}`;
}

async function deriveCodeKey(
  sixDigitCode: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const subtle = getSubtle();
  const cleanCode = normalizeSixDigitCode(sixDigitCode);
  if (cleanCode.length !== 6) {
    throw new Error('O código de pareamento deve conter exatamente 6 dígitos.');
  }
  const baseKey = await subtle.importKey(
    'raw',
    toArrayBuffer(new TextEncoder().encode(`escola-pair-v1:${cleanCode}`)),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  );
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Wraps the school's permanent 256-bit secret key using a short-lived 6-digit pairing code.
 * Even during the 10-minute pairing window, the server only holds encrypted ciphertext.
 */
export async function wrapSecretKeyWithPairingCode(
  payload: Omit<UnwrappedPairingPayload, 'createdAt'>,
  sixDigitCode: string,
): Promise<WrappedPairingSecret> {
  const subtle = getSubtle();
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);

  const codeKey = await deriveCodeKey(sixDigitCode, salt, PAIRING_KDF_ITERATIONS);
  const fullPayload: UnwrappedPairingPayload = {
    ...payload,
    createdAt: new Date().toISOString(),
  };

  const plainBytes = new TextEncoder().encode(JSON.stringify(fullPayload));
  const cipherBuffer = await subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    codeKey,
    toArrayBuffer(plainBytes),
  );

  return {
    version: 1,
    algorithm: 'AES-GCM-256',
    kdf: 'PBKDF2-SHA256',
    iterations: PAIRING_KDF_ITERATIONS,
    saltBase64Url: bytesToBase64Url(salt),
    ivBase64Url: bytesToBase64Url(iv),
    ciphertextBase64Url: bytesToBase64Url(new Uint8Array(cipherBuffer)),
  };
}

/**
 * Unwraps the school's permanent 256-bit secret key using the 6-digit pairing code.
 */
export async function unwrapSecretKeyWithPairingCode(
  wrapped: WrappedPairingSecret,
  sixDigitCode: string,
): Promise<UnwrappedPairingPayload> {
  const subtle = getSubtle();
  if (!wrapped || wrapped.version !== 1 || !wrapped.ciphertextBase64Url) {
    throw new Error('Ticket de pareamento inválido.');
  }

  const salt = base64UrlToBytes(wrapped.saltBase64Url);
  const iv = base64UrlToBytes(wrapped.ivBase64Url);
  const cipherBytes = base64UrlToBytes(wrapped.ciphertextBase64Url);
  const codeKey = await deriveCodeKey(sixDigitCode, salt, wrapped.iterations);

  try {
    const plainBuffer = await subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      codeKey,
      toArrayBuffer(cipherBytes),
    );
    const parsed = JSON.parse(
      new TextDecoder().decode(plainBuffer),
    ) as UnwrappedPairingPayload;

    if (!parsed.secretKey || !parsed.role) {
      throw new Error('Dados de pareamento incompletos.');
    }
    return parsed;
  } catch {
    throw new Error(
      'Código de pareamento incorreto ou expirado. Gere um novo código na Coordenação.',
    );
  }
}

/**
 * Builds an instant QR-code pairing URL.
 * Uses the URL #fragment so the secret key is NEVER sent to HTTP servers or logs.
 */
export function buildQrPairingUrl(params: {
  origin: string;
  secretKey: string;
  role: SyncDeviceRole;
  schoolLabel: string;
}): string {
  const hashParams = new URLSearchParams();
  hashParams.set('k', params.secretKey);
  hashParams.set('r', params.role);
  if (params.schoolLabel.trim()) {
    hashParams.set('s', params.schoolLabel.trim());
  }
  const cleanOrigin = params.origin.replace(/\/+$/, '');
  return `${cleanOrigin}/conectar#${hashParams.toString()}`;
}

/**
 * Parses a QR-code pairing URL fragment (#k=...&r=...&s=...).
 */
export function parseQrPairingFragment(hash: string): {
  secretKey: string;
  role: SyncDeviceRole;
  schoolLabel: string;
} | null {
  const cleanHash = hash.replace(/^#/, '').trim();
  if (!cleanHash) return null;

  const params = new URLSearchParams(cleanHash);
  const secretKey = params.get('k')?.trim() ?? '';
  const rawRole = params.get('r')?.trim() ?? 'portaria';
  const schoolLabel = params.get('s')?.trim() || 'Escola';

  if (!secretKey) return null;

  try {
    const decoded = base64UrlToBytes(secretKey);
    if (decoded.byteLength !== 32) {
      return null;
    }
  } catch {
    return null;
  }

  const role: SyncDeviceRole =
    rawRole === 'cantina' ||
    rawRole === 'refeitorio' ||
    rawRole === 'coordenacao'
      ? rawRole
      : 'portaria';

  return { secretKey, role, schoolLabel };
}
