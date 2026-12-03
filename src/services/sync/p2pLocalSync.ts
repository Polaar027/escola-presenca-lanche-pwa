export type P2PConnectionState =
  | 'idle'
  | 'creating_offer'
  | 'awaiting_answer'
  | 'creating_answer'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'error';

export interface P2PSyncMessage {
  type: 'sync_full_backup' | 'sync_ping' | 'sync_ack';
  sentAt: string;
  payload?: string;
  summary?: string;
}

export interface P2PLocalSession {
  getState(): P2PConnectionState;
  createHostOffer(): Promise<string>;
  acceptClientAnswer(encodedAnswer: string): Promise<void>;
  acceptHostOfferAndCreateAnswer(encodedOffer: string): Promise<string>;
  sendBackupPayload(rawJson: string): Promise<void>;
  close(): void;
}

interface P2PChunkFrame {
  chunkId: string;
  index: number;
  total: number;
  data: string;
}

interface ChunkAssemblyState {
  total: number;
  chunks: Array<string | undefined>;
  receivedCount: number;
}

interface CompactSdpSignal {
  type: RTCSdpType;
  sdp: string;
}

const ICE_GATHERING_TIMEOUT_MS = 2500;
const CHUNK_SIZE_CHARS = 16 * 1024;
const HIGH_WATER_MARK_BYTES = 256 * 1024;
const DATA_CHANNEL_LABEL = 'escola-local-sync';

function utf8ToUrlSafeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const sliceSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += sliceSize) {
    const slice = bytes.subarray(offset, offset + sliceSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function urlSafeBase64ToUtf8(encoded: string): string {
  const normalized = encoded
    .trim()
    .replace(/\s+/g, '')
    .replace(/-/g, '+')
    .replace(/_/g, '/');

  if (normalized.length === 0) {
    throw new Error('Código de pareamento P2P vazio ou inválido.');
  }

  const padding = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padding);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function encodeSignal(description: RTCSessionDescriptionInit): string {
  if (!description.type || typeof description.sdp !== 'string' || !description.sdp) {
    throw new Error('Descrição SDP local indisponível para gerar o código P2P.');
  }

  const compact: CompactSdpSignal = {
    type: description.type,
    sdp: description.sdp,
  };
  return utf8ToUrlSafeBase64(JSON.stringify(compact));
}

function decodeSignal(
  encoded: string,
  expectedType: 'offer' | 'answer',
): RTCSessionDescriptionInit {
  let parsed: unknown;
  try {
    const json = urlSafeBase64ToUtf8(encoded);
    parsed = JSON.parse(json);
  } catch {
    throw new Error(
      'Código de pareamento P2P inválido ou corrompido. Verifique se foi copiado por completo.',
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Formato do código de pareamento P2P inválido.');
  }

  const candidate = parsed as Partial<CompactSdpSignal>;
  if (candidate.type !== expectedType || typeof candidate.sdp !== 'string' || !candidate.sdp) {
    const expectedLabel = expectedType === 'offer' ? 'oferta (Host)' : 'resposta (Cliente)';
    throw new Error(
      `Código de pareamento incompatível: esperado um código de ${expectedLabel}.`,
    );
  }

  return {
    type: candidate.type,
    sdp: candidate.sdp,
  };
}

function createChunkId(): string {
  if (
    typeof globalThis !== 'undefined' &&
    globalThis.crypto &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return globalThis.crypto.randomUUID();
  }
  return `chunk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function waitForIceGatheringComplete(
  peerConnection: RTCPeerConnection,
  timeoutMs = ICE_GATHERING_TIMEOUT_MS,
): Promise<void> {
  if (peerConnection.iceGatheringState === 'complete') {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    let settled = false;

    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timerId);
      peerConnection.removeEventListener('icegatheringstatechange', onStateChange);
      peerConnection.removeEventListener('icecandidate', onIceCandidate);
      resolve();
    };

    const onStateChange = () => {
      if (peerConnection.iceGatheringState === 'complete') {
        finish();
      }
    };

    const onIceCandidate = (event: RTCPeerConnectionIceEvent) => {
      if (!event.candidate) {
        finish();
      }
    };

    const timerId = setTimeout(finish, timeoutMs);
    peerConnection.addEventListener('icegatheringstatechange', onStateChange);
    peerConnection.addEventListener('icecandidate', onIceCandidate);
  });
}

function waitForBufferDrain(channel: RTCDataChannel): Promise<void> {
  if (channel.bufferedAmount <= HIGH_WATER_MARK_BYTES) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    let settled = false;

    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timerId);
      channel.removeEventListener('bufferedamountlow', finish);
      resolve();
    };

    const timerId = setTimeout(finish, 150);
    channel.addEventListener('bufferedamountlow', finish);
  });
}

function isChunkFrame(value: unknown): value is P2PChunkFrame {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const frame = value as Partial<P2PChunkFrame>;
  return (
    typeof frame.chunkId === 'string' &&
    typeof frame.index === 'number' &&
    Number.isInteger(frame.index) &&
    frame.index >= 0 &&
    typeof frame.total === 'number' &&
    Number.isInteger(frame.total) &&
    frame.total > 0 &&
    frame.index < frame.total &&
    typeof frame.data === 'string'
  );
}

export function isWebRTCSupported(): boolean {
  return (
    typeof globalThis !== 'undefined' &&
    typeof globalThis.RTCPeerConnection === 'function'
  );
}

export function createP2PLocalSession(callbacks: {
  onStateChange?: (state: P2PConnectionState, detail?: string) => void;
  onBackupReceived?: (rawJson: string) => void | Promise<void>;
}): P2PLocalSession {
  let state: P2PConnectionState = 'idle';
  let peerConnection: RTCPeerConnection | null = null;
  let dataChannel: RTCDataChannel | null = null;
  const pendingChunks = new Map<string, ChunkAssemblyState>();

  const setState = (nextState: P2PConnectionState, detail?: string) => {
    state = nextState;
    callbacks.onStateChange?.(nextState, detail);
  };

  const cleanupTransport = () => {
    pendingChunks.clear();

    if (dataChannel) {
      dataChannel.onopen = null;
      dataChannel.onclose = null;
      dataChannel.onerror = null;
      dataChannel.onmessage = null;
      try {
        dataChannel.close();
      } catch {
        // Ignore close errors during teardown.
      }
      dataChannel = null;
    }

    if (peerConnection) {
      peerConnection.ondatachannel = null;
      peerConnection.onconnectionstatechange = null;
      peerConnection.oniceconnectionstatechange = null;
      try {
        peerConnection.close();
      } catch {
        // Ignore close errors during teardown.
      }
      peerConnection = null;
    }
  };

  const ensureWebRTCSupported = () => {
    if (!isWebRTCSupported()) {
      const message =
        'WebRTC local não está disponível neste navegador ou ambiente.';
      setState('error', message);
      throw new Error(message);
    }
  };

  const sendControlMessage = (message: P2PSyncMessage) => {
    if (!dataChannel || dataChannel.readyState !== 'open') {
      return;
    }
    try {
      dataChannel.send(JSON.stringify(message));
    } catch {
      // Ignore best-effort control messages if channel closed mid-flight.
    }
  };

  const handleAssembledMessage = (rawMessage: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawMessage);
    } catch {
      return;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return;
    }

    const message = parsed as Partial<P2PSyncMessage>;
    if (message.type === 'sync_full_backup' && typeof message.payload === 'string') {
      const result = callbacks.onBackupReceived?.(message.payload);
      Promise.resolve(result)
        .then(() => {
          sendControlMessage({
            type: 'sync_ack',
            sentAt: new Date().toISOString(),
            summary: 'Backup recebido e processado com sucesso.',
          });
        })
        .catch((err: unknown) => {
          const detail =
            err instanceof Error
              ? err.message
              : 'Falha ao processar backup recebido via P2P local.';
          setState('error', detail);
        });
      return;
    }

    if (message.type === 'sync_ping') {
      sendControlMessage({
        type: 'sync_ack',
        sentAt: new Date().toISOString(),
        summary: 'pong',
      });
    }
  };

  const handleChannelMessage = (rawData: unknown) => {
    if (typeof rawData !== 'string') {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      return;
    }

    if (isChunkFrame(parsed)) {
      let assembly = pendingChunks.get(parsed.chunkId);
      if (!assembly) {
        assembly = {
          total: parsed.total,
          chunks: new Array<string | undefined>(parsed.total),
          receivedCount: 0,
        };
        pendingChunks.set(parsed.chunkId, assembly);
      }

      if (assembly.chunks[parsed.index] === undefined) {
        assembly.chunks[parsed.index] = parsed.data;
        assembly.receivedCount += 1;
      }

      if (assembly.receivedCount === assembly.total) {
        pendingChunks.delete(parsed.chunkId);
        const fullPayload = assembly.chunks.join('');
        handleAssembledMessage(fullPayload);
      }
      return;
    }

    handleAssembledMessage(rawData);
  };

  const attachDataChannel = (channel: RTCDataChannel) => {
    dataChannel = channel;
    try {
      channel.bufferedAmountLowThreshold = Math.floor(HIGH_WATER_MARK_BYTES / 2);
    } catch {
      // Some WebRTC implementations keep bufferedAmountLowThreshold read-only.
    }

    channel.onopen = () => {
      setState('connected', 'Canal P2P local conectado na rede Wi-Fi.');
    };

    channel.onclose = () => {
      if (state !== 'disconnected' && state !== 'error') {
        setState('disconnected', 'Canal P2P local encerrado.');
      }
    };

    channel.onerror = () => {
      setState('error', 'Erro no canal de dados P2P local.');
    };

    channel.onmessage = (event: MessageEvent) => {
      handleChannelMessage(event.data);
    };
  };

  const createLocalPeerConnection = (): RTCPeerConnection => {
    const pc = new RTCPeerConnection({ iceServers: [] });

    pc.onconnectionstatechange = () => {
      const connectionState = pc.connectionState;
      if (connectionState === 'connected' && dataChannel?.readyState === 'open') {
        setState('connected', 'Conexão P2P local estabelecida.');
      } else if (connectionState === 'failed') {
        setState(
          'error',
          'Falha na conexão P2P local. Verifique se ambos os dispositivos estão no mesmo Wi-Fi.',
        );
      } else if (
        (connectionState === 'disconnected' || connectionState === 'closed') &&
        state !== 'disconnected' &&
        state !== 'error'
      ) {
        setState('disconnected', 'Conexão P2P local desconectada.');
      }
    };

    return pc;
  };

  return {
    getState(): P2PConnectionState {
      return state;
    },

    async createHostOffer(): Promise<string> {
      ensureWebRTCSupported();
      cleanupTransport();
      setState('creating_offer', 'Gerando código de pareamento local...');

      try {
        const pc = createLocalPeerConnection();
        peerConnection = pc;

        const channel = pc.createDataChannel(DATA_CHANNEL_LABEL, {
          ordered: true,
        });
        attachDataChannel(channel);

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await waitForIceGatheringComplete(pc);

        if (!pc.localDescription) {
          throw new Error('Não foi possível finalizar a oferta WebRTC local.');
        }

        const encodedOffer = encodeSignal(pc.localDescription);
        setState(
          'awaiting_answer',
          'Aguardando código de resposta do outro dispositivo.',
        );
        return encodedOffer;
      } catch (err: unknown) {
        const message =
          err instanceof Error
            ? err.message
            : 'Erro ao criar oferta P2P local.';
        setState('error', message);
        throw err instanceof Error ? err : new Error(message);
      }
    },

    async acceptClientAnswer(encodedAnswer: string): Promise<void> {
      ensureWebRTCSupported();
      if (!peerConnection) {
        const message =
          'Nenhuma sessão Host ativa. Gere uma oferta antes de aceitar a resposta.';
        setState('error', message);
        throw new Error(message);
      }

      try {
        const answer = decodeSignal(encodedAnswer, 'answer');
        setState('connecting', 'Conectando ao dispositivo na rede local...');
        await peerConnection.setRemoteDescription(answer);
      } catch (err: unknown) {
        const message =
          err instanceof Error
            ? err.message
            : 'Erro ao aplicar código de resposta P2P.';
        setState('error', message);
        throw err instanceof Error ? err : new Error(message);
      }
    },

    async acceptHostOfferAndCreateAnswer(encodedOffer: string): Promise<string> {
      ensureWebRTCSupported();
      cleanupTransport();
      setState('creating_answer', 'Processando código do Host e gerando resposta...');

      try {
        const offer = decodeSignal(encodedOffer, 'offer');
        const pc = createLocalPeerConnection();
        peerConnection = pc;

        pc.ondatachannel = (event: RTCDataChannelEvent) => {
          attachDataChannel(event.channel);
        };

        await pc.setRemoteDescription(offer);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await waitForIceGatheringComplete(pc);

        if (!pc.localDescription) {
          throw new Error('Não foi possível finalizar a resposta WebRTC local.');
        }

        const encodedAnswer = encodeSignal(pc.localDescription);
        setState(
          'connecting',
          'Código de resposta pronto. Envie-o ao Host para concluir a conexão.',
        );
        return encodedAnswer;
      } catch (err: unknown) {
        const message =
          err instanceof Error
            ? err.message
            : 'Erro ao aceitar oferta P2P local.';
        setState('error', message);
        throw err instanceof Error ? err : new Error(message);
      }
    },

    async sendBackupPayload(rawJson: string): Promise<void> {
      if (!dataChannel || dataChannel.readyState !== 'open') {
        throw new Error(
          'A conexão P2P local não está aberta para envio de backup.',
        );
      }

      const message: P2PSyncMessage = {
        type: 'sync_full_backup',
        sentAt: new Date().toISOString(),
        payload: rawJson,
        summary: `Backup local (${rawJson.length} caracteres)`,
      };

      const serialized = JSON.stringify(message);
      const totalChunks = Math.max(
        1,
        Math.ceil(serialized.length / CHUNK_SIZE_CHARS),
      );
      const chunkId = createChunkId();

      for (let index = 0; index < totalChunks; index += 1) {
        if (!dataChannel || dataChannel.readyState !== 'open') {
          throw new Error(
            'A conexão P2P local foi interrompida durante o envio do backup.',
          );
        }

        await waitForBufferDrain(dataChannel);

        const start = index * CHUNK_SIZE_CHARS;
        const frame: P2PChunkFrame = {
          chunkId,
          index,
          total: totalChunks,
          data: serialized.slice(start, start + CHUNK_SIZE_CHARS),
        };

        dataChannel.send(JSON.stringify(frame));
      }
    },

    close(): void {
      cleanupTransport();
      if (state !== 'idle' && state !== 'disconnected') {
        setState('disconnected', 'Sessão P2P local encerrada.');
      }
    },
  };
}
