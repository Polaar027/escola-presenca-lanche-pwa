import { describe, expect, it } from 'vitest';
import {
  buildQrPairingUrl,
  decryptWithSchoolKey,
  deriveRoomId,
  encryptWithSchoolKey,
  formatSixDigitCode,
  generateSchoolSecretKey,
  parseQrPairingFragment,
  unwrapSecretKeyWithPairingCode,
  wrapSecretKeyWithPairingCode,
} from '../services/sync/e2eeRoomCrypto';

describe('e2eeRoomCrypto (Zero-Knowledge E2EE & 6-Digit / QR Pairing)', () => {
  it('encrypts and decrypts payloads including 128D face descriptors with school AES-256-GCM key', async () => {
    const key = generateSchoolSecretKey();
    const roomId1 = await deriveRoomId(key);
    const roomId2 = await deriveRoomId(key);

    expect(roomId1).toMatch(/^[a-f0-9]{32}$/);
    expect(roomId1).toBe(roomId2);

    const samplePayload = JSON.stringify({
      students: [
        {
          id: 'st-1',
          name: 'João Pedro da Silva',
          descriptors: [Array.from({ length: 128 }, (_, i) => Number((i * 0.004).toFixed(4)))],
        },
      ],
    });

    const cipher = await encryptWithSchoolKey(samplePayload, key);
    expect(cipher).not.toContain('João Pedro');
    expect(cipher.split('.')).toHaveLength(2);

    const plain = await decryptWithSchoolKey(cipher, key);
    expect(plain).toBe(samplePayload);
  });

  it('rejects decryption when using a different school key', async () => {
    const keyA = generateSchoolSecretKey();
    const keyB = generateSchoolSecretKey();

    const cipher = await encryptWithSchoolKey('{"secret":true}', keyA);
    await expect(decryptWithSchoolKey(cipher, keyB)).rejects.toThrow(
      /Falha ao descriptografar/i,
    );
  });

  it('wraps and unwraps school key using a 6-digit pairing code and rejects wrong codes', async () => {
    const key = generateSchoolSecretKey();
    const code = '482915';
    expect(formatSixDigitCode(code)).toBe('482-915');

    const wrapped = await wrapSecretKeyWithPairingCode(
      {
        secretKey: key,
        role: 'cantina',
        schoolLabel: 'EMEF São José',
      },
      code,
    );

    expect(JSON.stringify(wrapped)).not.toContain(key);
    expect(JSON.stringify(wrapped)).not.toContain('EMEF São José');

    const unwrapped = await unwrapSecretKeyWithPairingCode(wrapped, '482-915');
    expect(unwrapped.secretKey).toBe(key);
    expect(unwrapped.role).toBe('cantina');
    expect(unwrapped.schoolLabel).toBe('EMEF São José');

    await expect(
      unwrapSecretKeyWithPairingCode(wrapped, '000000'),
    ).rejects.toThrow(/Código de pareamento incorreto/i);
  });

  it('builds and parses QR Code pairing URLs with secret key isolated in #fragment', () => {
    const key = generateSchoolSecretKey();
    const url = buildQrPairingUrl({
      origin: 'https://escola-presenca-lanche-pwa.netlify.app',
      secretKey: key,
      role: 'portaria',
      schoolLabel: 'Escola Modelo',
    });

    const parsedUrl = new URL(url);
    expect(parsedUrl.pathname).toBe('/conectar');
    expect(parsedUrl.search).toBe(''); // Never in query string!
    expect(parsedUrl.hash).toContain(`k=${key}`);

    const parsedFragment = parseQrPairingFragment(parsedUrl.hash);
    expect(parsedFragment).toEqual({
      secretKey: key,
      role: 'portaria',
      schoolLabel: 'Escola Modelo',
    });
  });
});
