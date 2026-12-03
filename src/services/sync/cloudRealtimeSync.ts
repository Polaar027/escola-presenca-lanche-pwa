import { useEffect, useRef, useState } from 'react';
import type { BackupPayloadV1 } from '../../domain/types';
import { schoolService } from '../schoolService';

const ENDPOINT = '/.netlify/functions/cantina-sync';
export const DEVICE_PORTAL_STORAGE_KEY = 'escola_device_default_portal';
export type DeviceDefaultPortal = 'portaria' | 'cantina';

export function getDeviceDefaultPortal(): DeviceDefaultPortal {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(DEVICE_PORTAL_STORAGE_KEY);
      if (saved === 'cantina') {
        return 'cantina';
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return 'portaria';
}

export function setDeviceDefaultPortal(portal: DeviceDefaultPortal): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(DEVICE_PORTAL_STORAGE_KEY, portal);
    }
  } catch {
    // Ignore storage access errors
  }
}

function isBrowserRuntimeForCloudSync(): boolean {
  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    return false;
  }
  // Skip automatic network fetches inside jsdom unit tests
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

let isApplyingCloudPull = false;
let lastKnownRemoteUpdatedAt: string | null = null;

export async function pushRealtimeSyncSnapshot(): Promise<boolean> {
  if (!isBrowserRuntimeForCloudSync() || isApplyingCloudPull) {
    return false;
  }

  try {
    const rawJson = await schoolService.exportBackupJson();
    const parsed = JSON.parse(rawJson) as BackupPayloadV1;

    // LGPD Data Minimization: strip all 128D biometric descriptors and photos before sending over network
    const sanitizedStudents = parsed.data.students.map((s) => ({
      id: s.id,
      name: s.name,
      nameNormalized: s.nameNormalized,
      enrollment: s.enrollment,
      enrollmentNormalized: s.enrollmentNormalized,
      className: s.className,
      shift: s.shift,
      descriptors: [] as number[][],
      active: s.active,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    }));

    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        students: sanitizedStudents,
        attendances: parsed.data.attendances,
        snacks: parsed.data.snacks,
      }),
    });

    if (!response.ok) {
      return false;
    }

    const result = (await response.json().catch(() => null)) as {
      ok?: boolean;
      updatedAt?: string;
    } | null;

    if (result?.updatedAt) {
      lastKnownRemoteUpdatedAt = result.updatedAt;
    }
    return Boolean(result?.ok);
  } catch {
    return false;
  }
}

export async function pullRealtimeSyncSnapshot(): Promise<boolean> {
  if (!isBrowserRuntimeForCloudSync()) {
    return false;
  }

  try {
    const response = await fetch(`${ENDPOINT}?t=${Date.now()}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
      cache: 'no-store',
    });

    if (!response.ok) {
      return false;
    }

    const data = (await response.json().catch(() => null)) as {
      ok?: boolean;
      updatedAt?: string;
      students?: BackupPayloadV1['data']['students'];
      attendances?: BackupPayloadV1['data']['attendances'];
      snacks?: BackupPayloadV1['data']['snacks'];
    } | null;

    if (!data || !data.ok) {
      return false;
    }

    const students = Array.isArray(data.students) ? data.students : [];
    const attendances = Array.isArray(data.attendances) ? data.attendances : [];
    const snacks = Array.isArray(data.snacks) ? data.snacks : [];

    if (
      students.length === 0 &&
      attendances.length === 0 &&
      snacks.length === 0
    ) {
      return true;
    }

    if (
      data.updatedAt &&
      lastKnownRemoteUpdatedAt &&
      data.updatedAt === lastKnownRemoteUpdatedAt
    ) {
      return true;
    }

    const syntheticBackup: BackupPayloadV1 = {
      app: 'escola-presenca-lanche-pwa',
      schemaVersion: 1,
      exportedAt: data.updatedAt ?? new Date().toISOString(),
      data: {
        students: students.map((s) => ({
          ...s,
          descriptors: [],
        })),
        attendances,
        snacks,
        settings: [],
      },
    };

    isApplyingCloudPull = true;
    try {
      await schoolService.importBackupJson(
        JSON.stringify(syntheticBackup),
        'merge',
      );
      if (data.updatedAt) {
        lastKnownRemoteUpdatedAt = data.updatedAt;
      }
    } finally {
      isApplyingCloudPull = false;
    }

    return true;
  } catch {
    return false;
  }
}

export interface UseRealtimeSyncOptions {
  enabled?: boolean;
  intervalMs?: number;
  onSynced?: () => void;
}

export function useRealtimeSync(options?: UseRealtimeSyncOptions): {
  syncStatus: 'idle' | 'syncing' | 'synced' | 'offline';
  lastSyncedAt: string | null;
} {
  const enabled = options?.enabled ?? true;
  const intervalMs = options?.intervalMs ?? 4000;
  const onSyncedRef = useRef(options?.onSynced);
  onSyncedRef.current = options?.onSynced;

  const [syncStatus, setSyncStatus] = useState<
    'idle' | 'syncing' | 'synced' | 'offline'
  >('idle');
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || !isBrowserRuntimeForCloudSync()) {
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
        const ok = await pullRealtimeSyncSnapshot();
        if (!cancelled) {
          if (ok) {
            setSyncStatus('synced');
            setLastSyncedAt(new Date().toISOString());
            onSyncedRef.current?.();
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
  }, [enabled, intervalMs]);

  return { syncStatus, lastSyncedAt };
}
