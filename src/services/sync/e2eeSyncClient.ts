import { useEffect, useRef, useState } from 'react';
import { schoolService } from '../schoolService';
import {
  buildQrPairingUrl,
  decryptWithSchoolKey,
  deriveRoomId,
  encryptWithSchoolKey,
  generateSchoolSecretKey,
  normalizeSixDigitCode,
  parseQrPairingFragment,
  unwrapSecretKeyWithPairingCode,
  wrapSecretKeyWithPairingCode,
  type SyncDeviceRole,
  type WrappedPairingSecret,
} from './e2eeRoomCrypto';
import { setDeviceDefaultPortal } from './cloudRealtimeSync';

const SYNC_ENDPOINT = '/.netlify/functions/school-sync';
const CONFIG_STORAGE_KEY = 'escola_e2ee_sync_config_v1';

export interface SchoolSyncConfig {
  secretKey: string;
  roomId: string;
  deviceId: string;
  deviceName: string;
  role: SyncDeviceRole;
  schoolLabel: string;
  pairedAt: string;
}

export interface ConnectedPeerDevice {
  deviceId: string;
  deviceName: string;
  role: string;
  updatedAt: string;
  isCurrentDevice: boolean;
}

export interface ActivePairingSession {
  code: string;
  qrUrl: string;
  targetRole: SyncDeviceRole;
  expiresAt: string;
}

const configListeners = new Set<() => void>();
const knownPeerEtags = new Map<string, string>();
let lastConnectedDevices: ConnectedPeerDevice[] = [];
let isApplyingPeerPull = false;

function notifyConfigListeners(): void {
  for (const listener of [...configListeners]) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function subscribeSyncConfig(listener: () => void): () => void {
  configListeners.add(listener);
  return () => {
    configListeners.delete(listener);
  };
}

function generateDeviceId(role: SyncDeviceRole): string {
  const randomPart =
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${role}-${randomPart}`;
}

function getDefaultDeviceName(role: SyncDeviceRole): string {
  switch (role) {
    case 'coordenacao':
      return 'PC Coordenação';
    case 'cantina':
      return 'Aparelho Cantina';
    case 'refeitorio':
      return 'Celular Refeitório';
    case 'portaria':
    default:
      return 'Celular Portaria';
  }
}

export function getSyncConfig(): SchoolSyncConfig | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    const raw = window.localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SchoolSyncConfig>;
    if (!parsed.secretKey || !parsed.roomId || !parsed.deviceId) {
      return null;
    }
    return {
      secretKey: parsed.secretKey,
      roomId: parsed.roomId,
      deviceId: parsed.deviceId,
      deviceName: parsed.deviceName || getDefaultDeviceName(parsed.role ?? 'portaria'),
      role: parsed.role ?? 'portaria',
      schoolLabel: parsed.schoolLabel || 'Escola',
      pairedAt: parsed.pairedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function saveSyncConfig(config: SchoolSyncConfig): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config));
  }
  knownPeerEtags.clear();
  notifyConfigListeners();
}

export function disconnectSyncConfig(): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem(CONFIG_STORAGE_KEY);
  }
  knownPeerEtags.clear();
  lastConnectedDevices = [];
  notifyConfigListeners();
}

export function getLastConnectedDevices(): ConnectedPeerDevice[] {
  return lastConnectedDevices;
}

function isNetworkSyncAllowed(): boolean {
  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    return false;
  }
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.userAgent === 'string' &&
    navigator.userAgent.toLowerCase().includes('jsdom')
  ) {
    return false;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  return true;
}

/**
 * Ensures the Central PC (Coordenação) has a persistent Zero-Knowledge E2EE room key.
 */
export async function ensureCentralSchoolRoom(
  schoolLabel = 'Escola',
  deviceName = 'PC Coordenação',
): Promise<SchoolSyncConfig> {
  const existing = getSyncConfig();
  if (existing) {
    return existing;
  }

  const secretKey = generateSchoolSecretKey();
  const roomId = await deriveRoomId(secretKey);
  const config: SchoolSyncConfig = {
    secretKey,
    roomId,
    deviceId: generateDeviceId('coordenacao'),
    deviceName: deviceName.trim() || 'PC Coordenação',
    role: 'coordenacao',
    schoolLabel: schoolLabel.trim() || 'Escola',
    pairedAt: new Date().toISOString(),
  };

  saveSyncConfig(config);
  return config;
}

function generateSixDigitCode(): string {
  const bytes = new Uint32Array(1);
  globalThis.crypto.getRandomValues(bytes);
  const num = 100_000 + (bytes[0] % 900_000);
  return String(num);
}

/**
 * Generates BOTH a 6-digit temporary pairing code (10 min TTL) AND an instant QR Code URL.
 * Also pushes the latest encrypted local data so the newly paired phone receives students + 128D biometrics right away.
 */
export async function createDevicePairingSession(params: {
  targetRole: SyncDeviceRole;
  schoolLabel?: string;
}): Promise<ActivePairingSession> {
  const settings = await schoolService.getSettings().catch(() => null);
  const schoolLabel =
    params.schoolLabel?.trim() || settings?.schoolName || 'Escola';
  const config = await ensureCentralSchoolRoom(schoolLabel);

  // Push current PC snapshot (students + 128D biometrics + attendances + snacks) encrypted with E2EE
  await pushE2EEDeviceSnapshot();

  const code = generateSixDigitCode();
  const wrappedSecret = await wrapSecretKeyWithPairingCode(
    {
      secretKey: config.secretKey,
      role: params.targetRole,
      schoolLabel: config.schoolLabel,
    },
    code,
  );

  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost:4173';

  const qrUrl = buildQrPairingUrl({
    origin,
    secretKey: config.secretKey,
    role: params.targetRole,
    schoolLabel: config.schoolLabel,
  });

  let expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  if (isNetworkSyncAllowed()) {
    const res = await fetch(SYNC_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'create_pairing',
        code,
        wrappedSecret,
      }),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      expiresAt?: string;
      error?: string;
    } | null;

    if (!res.ok || !data?.ok) {
      throw new Error(
        data?.error ||
          'Não foi possível registrar o código de 6 dígitos no servidor. Use o QR Code ou tente novamente.',
      );
    }
    if (data.expiresAt) {
      expiresAt = data.expiresAt;
    }
  }

  return {
    code,
    qrUrl,
    targetRole: params.targetRole,
    expiresAt,
  };
}

/**
 * Pairs a phone/tablet using ONLY a 6-digit code generated by the Central PC.
 */
export async function pairDeviceWithSixDigitCode(
  rawCode: string,
  customDeviceName?: string,
): Promise<SchoolSyncConfig> {
  const code = normalizeSixDigitCode(rawCode);
  if (code.length !== 6) {
    throw new Error('Digite os 6 dígitos do código exibido na Coordenação.');
  }

  const res = await fetch(`${SYNC_ENDPOINT}?pairingCode=${code}&t=${Date.now()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });

  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    wrappedSecret?: WrappedPairingSecret;
    error?: string;
  } | null;

  if (!res.ok || !data?.ok || !data.wrappedSecret) {
    throw new Error(
      data?.error || 'Código não encontrado ou expirado. Gere um novo código na Coordenação.',
    );
  }

  const unwrapped = await unwrapSecretKeyWithPairingCode(
    data.wrappedSecret,
    code,
  );
  const roomId = await deriveRoomId(unwrapped.secretKey);
  const config: SchoolSyncConfig = {
    secretKey: unwrapped.secretKey,
    roomId,
    deviceId: generateDeviceId(unwrapped.role),
    deviceName:
      customDeviceName?.trim() || getDefaultDeviceName(unwrapped.role),
    role: unwrapped.role,
    schoolLabel: unwrapped.schoolLabel,
    pairedAt: new Date().toISOString(),
  };

  saveSyncConfig(config);
  if (config.role === 'cantina') {
    setDeviceDefaultPortal('cantina');
  } else if (config.role === 'portaria' || config.role === 'refeitorio') {
    setDeviceDefaultPortal('portaria');
  }

  // Immediately pull encrypted students (with 128D biometrics) & push own slot
  await pullE2EEPeerSnapshots();
  await pushE2EEDeviceSnapshot();
  return config;
}

/**
 * Pairs a phone/tablet directly from a scanned QR Code URL fragment (#k=...&r=...&s=...).
 */
export async function pairDeviceFromQrFragment(
  hash: string,
  customDeviceName?: string,
): Promise<SchoolSyncConfig> {
  const parsed = parseQrPairingFragment(hash);
  if (!parsed) {
    throw new Error('QR Code de conexão inválido ou incompleto.');
  }

  const roomId = await deriveRoomId(parsed.secretKey);
  const config: SchoolSyncConfig = {
    secretKey: parsed.secretKey,
    roomId,
    deviceId: generateDeviceId(parsed.role),
    deviceName: customDeviceName?.trim() || getDefaultDeviceName(parsed.role),
    role: parsed.role,
    schoolLabel: parsed.schoolLabel,
    pairedAt: new Date().toISOString(),
  };

  saveSyncConfig(config);
  if (config.role === 'cantina') {
    setDeviceDefaultPortal('cantina');
  } else if (config.role === 'portaria' || config.role === 'refeitorio') {
    setDeviceDefaultPortal('portaria');
  }

  await pullE2EEPeerSnapshots();
  await pushE2EEDeviceSnapshot();
  return config;
}

/**
 * Encrypts this device's full IndexedDB backup (INCLUDING 128D face descriptors)
 * with the school's AES-256-GCM key and uploads ONLY to this device's slot.
 */
export async function pushE2EEDeviceSnapshot(): Promise<boolean> {
  if (!isNetworkSyncAllowed() || isApplyingPeerPull) {
    return false;
  }
  const config = getSyncConfig();
  if (!config) {
    return false;
  }

  try {
    const rawJson = await schoolService.exportBackupJson();
    const ciphertext = await encryptWithSchoolKey(rawJson, config.secretKey);

    const res = await fetch(SYNC_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'push',
        roomId: config.roomId,
        deviceId: config.deviceId,
        deviceName: config.deviceName,
        role: config.role,
        ciphertext,
      }),
    });

    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Pulls all peer devices' encrypted snapshots in the same school room,
 * decrypts them locally with AES-256-GCM, and merges students (with 128D biometrics),
 * attendances, and snacks into IndexedDB.
 */
export async function pullE2EEPeerSnapshots(): Promise<{
  ok: boolean;
  devices: ConnectedPeerDevice[];
  mergedPeers: number;
}> {
  if (!isNetworkSyncAllowed()) {
    return { ok: false, devices: lastConnectedDevices, mergedPeers: 0 };
  }
  const config = getSyncConfig();
  if (!config) {
    return { ok: false, devices: [], mergedPeers: 0 };
  }

  try {
    const etagPairs = Array.from(knownPeerEtags.entries())
      .map(([devId, etag]) => `${devId}:${etag}`)
      .join(',');

    const params = new URLSearchParams({
      roomId: config.roomId,
      excludeDeviceId: config.deviceId,
      t: String(Date.now()),
    });
    if (etagPairs) {
      params.set('knownEtags', etagPairs);
    }

    const res = await fetch(`${SYNC_ENDPOINT}?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });

    if (!res.ok) {
      return { ok: false, devices: lastConnectedDevices, mergedPeers: 0 };
    }

    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      devices?: Array<{
        deviceId: string;
        deviceName: string;
        role: string;
        updatedAt: string;
        etag: string;
        unchanged?: boolean;
        ciphertext?: string;
      }>;
    } | null;

    if (!data?.ok || !Array.isArray(data.devices)) {
      return { ok: false, devices: lastConnectedDevices, mergedPeers: 0 };
    }

    const peerList: ConnectedPeerDevice[] = data.devices.map((d) => ({
      deviceId: d.deviceId,
      deviceName: d.deviceName,
      role: d.role,
      updatedAt: d.updatedAt,
      isCurrentDevice: d.deviceId === config.deviceId,
    }));
    lastConnectedDevices = peerList;

    let mergedPeers = 0;
    isApplyingPeerPull = true;
    try {
      for (const peer of data.devices) {
        if (
          peer.deviceId === config.deviceId ||
          peer.unchanged ||
          !peer.ciphertext
        ) {
          continue;
        }
        try {
          const decryptedJson = await decryptWithSchoolKey(
            peer.ciphertext,
            config.secretKey,
          );
          await schoolService.importBackupJson(decryptedJson, 'merge');
          if (peer.etag) {
            knownPeerEtags.set(peer.deviceId, peer.etag);
          }
          mergedPeers += 1;
        } catch {
          // Ignore individual peer decrypt errors so one bad slot never blocks others
        }
      }
    } finally {
      isApplyingPeerPull = false;
    }

    return { ok: true, devices: peerList, mergedPeers };
  } catch {
    return { ok: false, devices: lastConnectedDevices, mergedPeers: 0 };
  }
}

export async function revokePeerDevice(targetDeviceId: string): Promise<boolean> {
  const config = getSyncConfig();
  if (!config || !isNetworkSyncAllowed()) return false;

  try {
    const res = await fetch(SYNC_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'revoke_device',
        roomId: config.roomId,
        targetDeviceId,
      }),
    });
    if (res.ok) {
      knownPeerEtags.delete(targetDeviceId);
      lastConnectedDevices = lastConnectedDevices.filter(
        (d) => d.deviceId !== targetDeviceId,
      );
      notifyConfigListeners();
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * React hook for live E2EE sync across paired school devices.
 */
export function useE2EESync(options?: {
  enabled?: boolean;
  intervalMs?: number;
  onMerged?: () => void;
}): {
  config: SchoolSyncConfig | null;
  connectedDevices: ConnectedPeerDevice[];
  syncStatus: 'unpaired' | 'syncing' | 'synced' | 'offline';
  lastSyncedAt: string | null;
  syncNow: () => Promise<void>;
} {
  const enabled = options?.enabled ?? true;
  const intervalMs = options?.intervalMs ?? 3500;
  const onMergedRef = useRef(options?.onMerged);
  onMergedRef.current = options?.onMerged;

  const [config, setConfig] = useState<SchoolSyncConfig | null>(() =>
    getSyncConfig(),
  );
  const [connectedDevices, setConnectedDevices] = useState<
    ConnectedPeerDevice[]
  >(() => getLastConnectedDevices());
  const [syncStatus, setSyncStatus] = useState<
    'unpaired' | 'syncing' | 'synced' | 'offline'
  >(() => (getSyncConfig() ? 'synced' : 'unpaired'));
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  useEffect(() => {
    return subscribeSyncConfig(() => {
      const next = getSyncConfig();
      setConfig(next);
      setConnectedDevices(getLastConnectedDevices());
      setSyncStatus(next ? 'synced' : 'unpaired');
    });
  }, []);

  const syncNow = async () => {
    const active = getSyncConfig();
    if (!active) {
      setSyncStatus('unpaired');
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setSyncStatus('offline');
      return;
    }
    setSyncStatus('syncing');
    await pushE2EEDeviceSnapshot();
    const res = await pullE2EEPeerSnapshots();
    if (res.ok) {
      setConnectedDevices(res.devices);
      setSyncStatus('synced');
      setLastSyncedAt(new Date().toISOString());
      if (res.mergedPeers > 0) {
        onMergedRef.current?.();
      }
    }
  };

  useEffect(() => {
    if (!enabled || !config || !isNetworkSyncAllowed()) {
      return;
    }

    let cancelled = false;
    let inFlight = false;

    const tick = async () => {
      if (cancelled || inFlight) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setSyncStatus('offline');
        return;
      }

      inFlight = true;
      try {
        const res = await pullE2EEPeerSnapshots();
        if (!cancelled && res.ok) {
          setConnectedDevices(res.devices);
          setSyncStatus('synced');
          setLastSyncedAt(new Date().toISOString());
          if (res.mergedPeers > 0) {
            onMergedRef.current?.();
          }
        }
      } finally {
        inFlight = false;
      }
    };

    void tick();
    const timer = window.setInterval(() => {
      void tick();
    }, intervalMs);

    const handleFocus = () => {
      void tick();
    };
    window.addEventListener('focus', handleFocus);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', handleFocus);
    };
  }, [enabled, config, intervalMs]);

  return { config, connectedDevices, syncStatus, lastSyncedAt, syncNow };
}
