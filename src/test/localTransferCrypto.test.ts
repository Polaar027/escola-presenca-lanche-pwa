import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  decryptBackupPayload,
  encryptBackupPayload,
  isEncryptedEnvelope,
  type EncryptedTransferEnvelopeV1,
} from '../services/crypto/localTransferCrypto';
import {
  createP2PLocalSession,
  isWebRTCSupported,
  type P2PConnectionState,
} from '../services/sync/p2pLocalSync';

describe('localTransferCrypto', () => {
  it('encrypts and decrypts backup JSON including 128-d biometric float arrays', async () => {
    const descriptor128 = Array.from({ length: 128 }, (_, index) =>
      Number(((Math.sin(index + 1) * 0.5) - 0.123456).toFixed(7)),
    );

    const sampleBackup = {
      version: 1,
      schoolName: 'E.M. Prof. João da Conceição — São Paulo',
      exportedAt: '2026-11-19T00:00:00.000Z',
      students: [
        {
          id: 'stu-001',
          name: 'Ana Clara Mendonça',
          grade: '5º Ano A',
          faceDescriptors: [descriptor128],
        },
      ],
      attendance: [{ studentId: 'stu-001', date: '2026-11-19', present: true }],
    };

    const plainJson = JSON.stringify(sampleBackup);
    const encrypted = await encryptBackupPayload(plainJson, 'escola2026');

    expect(isEncryptedEnvelope(encrypted)).toBe(true);

    const parsedEnvelope = JSON.parse(encrypted) as EncryptedTransferEnvelopeV1;
    expect(parsedEnvelope.app).toBe('escola-presenca-lanche-pwa');
    expect(parsedEnvelope.format).toBe('encrypted-transfer-v1');
    expect(parsedEnvelope.algorithm).toBe('AES-GCM-256');
    expect(parsedEnvelope.kdf).toBe('PBKDF2-SHA256');
    expect(parsedEnvelope.iterations).toBe(150000);
    expect(parsedEnvelope.saltBase64.length).toBeGreaterThan(0);
    expect(parsedEnvelope.ivBase64.length).toBeGreaterThan(0);
    expect(parsedEnvelope.ciphertextBase64.length).toBeGreaterThan(0);
    expect(encrypted).not.toContain('Ana Clara Mendonça');

    const decrypted = await decryptBackupPayload(encrypted, 'escola2026');
    expect(decrypted).toBe(plainJson);
    expect(JSON.parse(decrypted)).toEqual(sampleBackup);
  });

  it('produces unique salt, iv, and ciphertext on repeated encryptions', async () => {
    const plainJson = JSON.stringify({ ok: true });
    const first = JSON.parse(
      await encryptBackupPayload(plainJson, 'senha-segura'),
    ) as EncryptedTransferEnvelopeV1;
    const second = JSON.parse(
      await encryptBackupPayload(plainJson, 'senha-segura'),
    ) as EncryptedTransferEnvelopeV1;

    expect(first.saltBase64).not.toBe(second.saltBase64);
    expect(first.ivBase64).not.toBe(second.ivBase64);
    expect(first.ciphertextBase64).not.toBe(second.ciphertextBase64);
  });

  it('fails cleanly with pt-BR error when decrypting with the wrong passphrase', async () => {
    const encrypted = await encryptBackupPayload(
      JSON.stringify({ students: [] }),
      'senha-correta',
    );

    await expect(
      decryptBackupPayload(encrypted, 'senha-errada'),
    ).rejects.toThrow('Senha incorreta ou arquivo criptografado corrompido.');
  });

  it('fails cleanly when passphrase is empty for an encrypted envelope', async () => {
    const encrypted = await encryptBackupPayload(
      JSON.stringify({ students: [] }),
      'senha-correta',
    );

    await expect(decryptBackupPayload(encrypted, '   ')).rejects.toThrow(
      /senha/i,
    );
  });

  it('fails cleanly with pt-BR error when ciphertext is tampered', async () => {
    const encrypted = await encryptBackupPayload(
      JSON.stringify({ students: [{ id: '1', name: 'Carlos' }] }),
      'chave1234',
    );

    const envelope = JSON.parse(encrypted) as EncryptedTransferEnvelopeV1;
    const rawBytes = Uint8Array.from(atob(envelope.ciphertextBase64), (c) =>
      c.charCodeAt(0),
    );
    rawBytes[0] = rawBytes[0] ^ 0xff;
    envelope.ciphertextBase64 = btoa(String.fromCharCode(...rawBytes));

    await expect(
      decryptBackupPayload(JSON.stringify(envelope), 'chave1234'),
    ).rejects.toThrow('Senha incorreta ou arquivo criptografado corrompido.');
  });

  it('rejects passphrases shorter than 4 characters', async () => {
    await expect(encryptBackupPayload('{}', '123')).rejects.toThrow(
      /pelo menos 4 caracteres/i,
    );
    await expect(encryptBackupPayload('{}', '  ab  ')).rejects.toThrow(
      /pelo menos 4 caracteres/i,
    );
  });

  it('identifies non-envelopes and passes through plain JSON unchanged', async () => {
    const plainJson = JSON.stringify({
      app: 'escola-presenca-lanche-pwa',
      students: [{ id: '1', name: 'Maria' }],
    });

    expect(isEncryptedEnvelope(plainJson)).toBe(false);
    expect(isEncryptedEnvelope('not json')).toBe(false);
    expect(isEncryptedEnvelope('')).toBe(false);
    expect(isEncryptedEnvelope('[]')).toBe(false);

    const result = await decryptBackupPayload(plainJson, '');
    expect(result).toBe(plainJson);
  });
});

describe('p2pLocalSync', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports WebRTC unsupported in Node environment and handles session calls gracefully', async () => {
    expect(isWebRTCSupported()).toBe(false);

    const states: Array<{ state: P2PConnectionState; detail?: string }> = [];
    const session = createP2PLocalSession({
      onStateChange: (state, detail) => {
        states.push({ state, detail });
      },
    });

    expect(session.getState()).toBe('idle');

    await expect(session.createHostOffer()).rejects.toThrow(/WebRTC/i);
    expect(session.getState()).toBe('error');

    await expect(session.acceptClientAnswer('invalid')).rejects.toThrow(
      /WebRTC/i,
    );
    await expect(
      session.acceptHostOfferAndCreateAnswer('invalid'),
    ).rejects.toThrow(/WebRTC/i);
    await expect(session.sendBackupPayload('{}')).rejects.toThrow(
      /não está aberta/i,
    );

    expect(states.some((entry) => entry.state === 'error')).toBe(true);
    expect(() => session.close()).not.toThrow();
    expect(session.getState()).toBe('disconnected');
  });

  it('exchanges offer/answer and transfers chunked large backup payloads over a mocked local RTCDataChannel', async () => {
    class MockDataChannel {
      readyState: RTCDataChannelState = 'connecting';
      bufferedAmount = 0;
      bufferedAmountLowThreshold = 0;
      onopen: ((ev: Event) => void) | null = null;
      onclose: ((ev: Event) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      onmessage: ((ev: MessageEvent) => void) | null = null;
      peer: MockDataChannel | null = null;
      sentFrames: string[] = [];

      addEventListener(): void {}
      removeEventListener(): void {}

      send(data: string): void {
        this.sentFrames.push(data);
        if (this.peer && this.peer.onmessage) {
          this.peer.onmessage({ data } as MessageEvent);
        }
      }

      close(): void {
        this.readyState = 'closed';
        this.onclose?.({} as Event);
      }
    }

    const instances: MockPeerConnection[] = [];

    class MockPeerConnection {
      iceGatheringState: RTCIceGatheringState = 'complete';
      connectionState: RTCPeerConnectionState = 'new';
      localDescription: RTCSessionDescriptionInit | null = null;
      remoteDescription: RTCSessionDescriptionInit | null = null;
      ondatachannel: ((ev: RTCDataChannelEvent) => void) | null = null;
      onconnectionstatechange: (() => void) | null = null;
      oniceconnectionstatechange: (() => void) | null = null;
      channel: MockDataChannel | null = null;
      config: RTCConfiguration;

      constructor(config: RTCConfiguration) {
        this.config = config;
        instances.push(this);
      }

      addEventListener(): void {}
      removeEventListener(): void {}

      createDataChannel(): RTCDataChannel {
        this.channel = new MockDataChannel();
        return this.channel as unknown as RTCDataChannel;
      }

      async createOffer(): Promise<RTCSessionDescriptionInit> {
        return { type: 'offer', sdp: 'v=0\r\no=- 123 2 IN IP4 192.168.1.10\r\n' };
      }

      async createAnswer(): Promise<RTCSessionDescriptionInit> {
        return { type: 'answer', sdp: 'v=0\r\no=- 456 2 IN IP4 192.168.1.11\r\n' };
      }

      async setLocalDescription(desc: RTCSessionDescriptionInit): Promise<void> {
        this.localDescription = desc;
      }

      async setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void> {
        this.remoteDescription = desc;
      }

      close(): void {
        this.connectionState = 'closed';
      }
    }

    vi.stubGlobal('RTCPeerConnection', MockPeerConnection);
    expect(isWebRTCSupported()).toBe(true);

    const receivedBackups: string[] = [];
    const host = createP2PLocalSession({});
    const client = createP2PLocalSession({
      onBackupReceived: (rawJson) => {
        receivedBackups.push(rawJson);
      },
    });

    const offerCode = await host.createHostOffer();
    expect(host.getState()).toBe('awaiting_answer');
    expect(instances[0]?.config).toEqual({ iceServers: [] });

    const answerCode = await client.acceptHostOfferAndCreateAnswer(offerCode);
    expect(client.getState()).toBe('connecting');
    expect(instances[1]?.config).toEqual({ iceServers: [] });

    await host.acceptClientAnswer(answerCode);
    expect(host.getState()).toBe('connecting');

    // Link mocked DataChannels and open them
    const hostChannel = instances[0].channel!;
    const clientChannel = new MockDataChannel();
    hostChannel.peer = clientChannel;
    clientChannel.peer = hostChannel;

    instances[1].ondatachannel?.({
      channel: clientChannel as unknown as RTCDataChannel,
    } as RTCDataChannelEvent);

    hostChannel.readyState = 'open';
    clientChannel.readyState = 'open';
    hostChannel.onopen?.({} as Event);
    clientChannel.onopen?.({} as Event);

    expect(host.getState()).toBe('connected');
    expect(client.getState()).toBe('connected');

    // Payload > 40KB to verify multi-chunk framing & reassembly
    const largePayload = JSON.stringify({
      students: Array.from({ length: 40 }, (_, idx) => ({
        id: `student-${idx}`,
        name: `Estudante Número ${idx}`,
        descriptor: Array.from({ length: 128 }, (__, d) =>
          Number(((idx + d) * 0.001).toFixed(4)),
        ),
      })),
    });

    await host.sendBackupPayload(largePayload);

    expect(hostChannel.sentFrames.length).toBeGreaterThan(2);
    expect(receivedBackups).toHaveLength(1);
    expect(receivedBackups[0]).toBe(largePayload);

    host.close();
    client.close();
    expect(host.getState()).toBe('disconnected');
    expect(client.getState()).toBe('disconnected');
  });
});
