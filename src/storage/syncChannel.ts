import type { ISOTimestamp } from '../domain/types';

export const SYNC_CHANNEL_NAME = 'escola-presenca-lanche-sync';

export type SyncEntityScope =
  | 'students'
  | 'attendances'
  | 'snacks'
  | 'settings'
  | 'all';

export interface SyncMessage {
  type: 'data_changed';
  scope: SyncEntityScope;
  sourceId: string;
  emittedAt: ISOTimestamp;
}

export type SyncListener = (message: SyncMessage) => void;

export interface BroadcastChannelLike {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
}

export type BroadcastChannelConstructorLike = new (
  name: string,
) => BroadcastChannelLike;

export interface CreateSyncChannelOptions {
  channelName?: string;
  BroadcastChannelCtor?: BroadcastChannelConstructorLike | null;
  sourceId?: string;
}

export interface SyncChannelClient {
  readonly sourceId: string;
  emit(scope: SyncEntityScope): void;
  subscribe(listener: SyncListener): () => void;
  close(): void;
  isSupported(): boolean;
}

function generateSourceId(): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return globalThis.crypto.randomUUID();
  }
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isSyncMessage(value: unknown): value is SyncMessage {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const msg = value as Record<string, unknown>;
  return (
    msg.type === 'data_changed' &&
    (msg.scope === 'students' ||
      msg.scope === 'attendances' ||
      msg.scope === 'snacks' ||
      msg.scope === 'settings' ||
      msg.scope === 'all') &&
    typeof msg.sourceId === 'string' &&
    typeof msg.emittedAt === 'string'
  );
}

export function createSyncChannel(
  options?: CreateSyncChannelOptions,
): SyncChannelClient {
  const channelName = options?.channelName ?? SYNC_CHANNEL_NAME;
  const sourceId = options?.sourceId ?? generateSourceId();
  const listeners = new Set<SyncListener>();

  const Ctor: BroadcastChannelConstructorLike | undefined =
    options?.BroadcastChannelCtor === null
      ? undefined
      : (options?.BroadcastChannelCtor ??
        (typeof globalThis.BroadcastChannel === 'function'
          ? (globalThis.BroadcastChannel as unknown as BroadcastChannelConstructorLike)
          : undefined));

  let channel: BroadcastChannelLike | null = null;

  if (Ctor) {
    try {
      channel = new Ctor(channelName);
      channel.onmessage = (event: MessageEvent<unknown>) => {
        const data = event?.data;
        if (!isSyncMessage(data) || data.sourceId === sourceId) {
          return;
        }
        for (const listener of [...listeners]) {
          try {
            listener(data);
          } catch {
            // Isolate listener errors
          }
        }
      };
    } catch {
      channel = null;
    }
  }

  return {
    sourceId,
    emit(scope: SyncEntityScope): void {
      if (!channel) {
        return;
      }
      const message: SyncMessage = {
        type: 'data_changed',
        scope,
        sourceId,
        emittedAt: new Date().toISOString(),
      };
      try {
        channel.postMessage(message);
      } catch {
        // Ignore closed or restricted BroadcastChannel failures
      }
    },
    subscribe(listener: SyncListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close(): void {
      listeners.clear();
      if (channel) {
        try {
          channel.onmessage = null;
          channel.close();
        } catch {
          // Ignore close errors
        }
        channel = null;
      }
    },
    isSupported(): boolean {
      return channel !== null;
    },
  };
}

export const syncChannel: SyncChannelClient = createSyncChannel();
