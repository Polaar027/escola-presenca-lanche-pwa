export interface EncryptedTransferEnvelopeV1 {
  app: 'escola-presenca-lanche-pwa';
  format: 'encrypted-transfer-v1';
  algorithm: 'AES-GCM-256';
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  saltBase64: string;
  ivBase64: string;
  ciphertextBase64: string;
  createdAt: string;
}

const APP_IDENTIFIER = 'escola-presenca-lanche-pwa';
const FORMAT_IDENTIFIER = 'encrypted-transfer-v1';
const PBKDF2_ITERATIONS = 150000;
const SALT_BYTE_LENGTH = 16;
const IV_BYTE_LENGTH = 12;
const MIN_PASSPHRASE_LENGTH = 4;

const DECRYPT_FAILURE_MESSAGE =
  'Senha incorreta ou arquivo criptografado corrompido.';

function getWebCrypto(): Crypto {
  if (
    typeof globalThis === 'undefined' ||
    !globalThis.crypto ||
    !globalThis.crypto.subtle ||
    typeof globalThis.crypto.getRandomValues !== 'function'
  ) {
    throw new Error(
      'Web Crypto API não está disponível neste ambiente para criptografia local.',
    );
  }
  return globalThis.crypto;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(bytes.byteLength);
  const view = new Uint8Array(buffer);
  view.set(bytes);
  return view;
}

async function deriveAesGcmKey(
  cryptoApi: Crypto,
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
  usage: KeyUsage[],
): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const keyMaterial = await cryptoApi.subtle.importKey(
    'raw',
    toArrayBufferView(encoder.encode(passphrase)),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  );

  return cryptoApi.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    {
      name: 'AES-GCM',
      length: 256,
    },
    false,
    usage,
  );
}

export function isEncryptedEnvelope(rawText: string): boolean {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    return false;
  }

  try {
    const parsed: unknown = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return false;
    }

    const candidate = parsed as Partial<EncryptedTransferEnvelopeV1>;
    return (
      candidate.app === APP_IDENTIFIER &&
      candidate.format === FORMAT_IDENTIFIER &&
      typeof candidate.ciphertextBase64 === 'string'
    );
  } catch {
    return false;
  }
}

export async function encryptBackupPayload(
  plainJson: string,
  passphrase: string,
): Promise<string> {
  const normalizedPassphrase = passphrase.trim();
  if (normalizedPassphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(
      `A senha de criptografia deve ter pelo menos ${MIN_PASSPHRASE_LENGTH} caracteres.`,
    );
  }

  const cryptoApi = getWebCrypto();
  const salt = new Uint8Array(new ArrayBuffer(SALT_BYTE_LENGTH));
  const iv = new Uint8Array(new ArrayBuffer(IV_BYTE_LENGTH));
  cryptoApi.getRandomValues(salt);
  cryptoApi.getRandomValues(iv);

  const key = await deriveAesGcmKey(
    cryptoApi,
    normalizedPassphrase,
    salt,
    PBKDF2_ITERATIONS,
    ['encrypt'],
  );

  const encoder = new TextEncoder();
  const plaintextBytes = toArrayBufferView(encoder.encode(plainJson));
  const encryptedBuffer = await cryptoApi.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
    },
    key,
    plaintextBytes,
  );

  const envelope: EncryptedTransferEnvelopeV1 = {
    app: APP_IDENTIFIER,
    format: FORMAT_IDENTIFIER,
    algorithm: 'AES-GCM-256',
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    saltBase64: bytesToBase64(salt),
    ivBase64: bytesToBase64(iv),
    ciphertextBase64: bytesToBase64(new Uint8Array(encryptedBuffer)),
    createdAt: new Date().toISOString(),
  };

  return JSON.stringify(envelope, null, 2);
}

export async function decryptBackupPayload(
  rawText: string,
  passphrase: string,
): Promise<string> {
  if (!isEncryptedEnvelope(rawText)) {
    return rawText;
  }

  const normalizedPassphrase = passphrase.trim();
  if (normalizedPassphrase.length === 0) {
    throw new Error(
      'Informe a senha para descriptografar o arquivo de backup.',
    );
  }

  const cryptoApi = getWebCrypto();

  let envelope: Partial<EncryptedTransferEnvelopeV1>;
  try {
    envelope = JSON.parse(rawText) as Partial<EncryptedTransferEnvelopeV1>;
  } catch {
    throw new Error(DECRYPT_FAILURE_MESSAGE);
  }

  if (
    typeof envelope.saltBase64 !== 'string' ||
    typeof envelope.ivBase64 !== 'string' ||
    typeof envelope.ciphertextBase64 !== 'string' ||
    typeof envelope.iterations !== 'number' ||
    !Number.isFinite(envelope.iterations) ||
    envelope.iterations <= 0
  ) {
    throw new Error(DECRYPT_FAILURE_MESSAGE);
  }

  let salt: Uint8Array<ArrayBuffer>;
  let iv: Uint8Array<ArrayBuffer>;
  let ciphertext: Uint8Array<ArrayBuffer>;

  try {
    salt = base64ToBytes(envelope.saltBase64);
    iv = base64ToBytes(envelope.ivBase64);
    ciphertext = base64ToBytes(envelope.ciphertextBase64);
  } catch {
    throw new Error(DECRYPT_FAILURE_MESSAGE);
  }

  try {
    const key = await deriveAesGcmKey(
      cryptoApi,
      normalizedPassphrase,
      salt,
      Math.floor(envelope.iterations),
      ['decrypt'],
    );

    const decryptedBuffer = await cryptoApi.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
      },
      key,
      ciphertext,
    );

    const decoder = new TextDecoder();
    return decoder.decode(decryptedBuffer);
  } catch {
    throw new Error(DECRYPT_FAILURE_MESSAGE);
  }
}
