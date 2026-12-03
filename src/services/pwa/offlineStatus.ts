import { useSyncExternalStore } from 'react';

export type SwRegistrationState =
  | 'unsupported'
  | 'checking'
  | 'ready'
  | 'unregistered';

export interface OfflineStatusSnapshot {
  readonly isOnline: boolean;
  readonly swState: SwRegistrationState;
  readonly isPersisted: boolean | null;
}

const SERVER_SNAPSHOT: OfflineStatusSnapshot = Object.freeze({
  isOnline: true,
  swState: 'unsupported',
  isPersisted: null,
});

function readNavigatorOnline(): boolean {
  return typeof navigator !== 'undefined' ? Boolean(navigator.onLine) : true;
}

function getInitialSwState(): SwRegistrationState {
  if (
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof navigator.serviceWorker?.getRegistration === 'function'
  ) {
    return 'checking';
  }
  return 'unsupported';
}

let currentSnapshot: OfflineStatusSnapshot = Object.freeze({
  isOnline: readNavigatorOnline(),
  swState: getInitialSwState(),
  isPersisted: null,
});

const listeners = new Set<() => void>();
let connectivityEpoch = 0;
let browserListenersAttached = false;

function commitSnapshot(
  next: OfflineStatusSnapshot,
  notify: boolean,
): OfflineStatusSnapshot {
  if (
    next.isOnline === currentSnapshot.isOnline &&
    next.swState === currentSnapshot.swState &&
    next.isPersisted === currentSnapshot.isPersisted
  ) {
    return currentSnapshot;
  }

  currentSnapshot = Object.freeze({ ...next });
  if (notify) {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  }
  return currentSnapshot;
}

function handleOnline() {
  connectivityEpoch += 1;
  commitSnapshot({ ...currentSnapshot, isOnline: true }, true);
}

function handleOffline() {
  connectivityEpoch += 1;
  commitSnapshot({ ...currentSnapshot, isOnline: false }, true);
}

function handleControllerChange() {
  void refreshOfflineStatus();
}

function attachBrowserListeners() {
  if (browserListenersAttached) {
    return;
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
  }

  if (
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof navigator.serviceWorker?.addEventListener === 'function'
  ) {
    navigator.serviceWorker.addEventListener(
      'controllerchange',
      handleControllerChange,
    );
  }

  browserListenersAttached = true;
}

function detachBrowserListeners() {
  if (!browserListenersAttached) {
    return;
  }

  if (typeof window !== 'undefined') {
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
  }

  if (
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof navigator.serviceWorker?.removeEventListener === 'function'
  ) {
    navigator.serviceWorker.removeEventListener(
      'controllerchange',
      handleControllerChange,
    );
  }

  browserListenersAttached = false;
}

export function getOfflineSnapshot(): OfflineStatusSnapshot {
  return currentSnapshot;
}

export function getServerSnapshot(): OfflineStatusSnapshot {
  return SERVER_SNAPSHOT;
}

export async function checkServiceWorkerReady(): Promise<SwRegistrationState> {
  if (
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    typeof navigator.serviceWorker?.getRegistration !== 'function'
  ) {
    return 'unsupported';
  }

  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) {
      return 'unregistered';
    }
    if (registration.active || navigator.serviceWorker.controller) {
      return 'ready';
    }
    if (registration.installing || registration.waiting) {
      return 'checking';
    }
    return 'unregistered';
  } catch {
    return 'unregistered';
  }
}

export async function requestPersistentStorage(): Promise<boolean> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.storage ||
    typeof navigator.storage.persist !== 'function'
  ) {
    return false;
  }

  try {
    const granted = Boolean(await navigator.storage.persist());
    commitSnapshot({ ...currentSnapshot, isPersisted: granted }, true);
    return granted;
  } catch {
    return false;
  }
}

export async function refreshOfflineStatus(): Promise<OfflineStatusSnapshot> {
  const epochBefore = connectivityEpoch;
  const swState = await checkServiceWorkerReady();

  let isPersisted = currentSnapshot.isPersisted;
  if (
    typeof navigator !== 'undefined' &&
    navigator.storage &&
    typeof navigator.storage.persisted === 'function'
  ) {
    try {
      isPersisted = Boolean(await navigator.storage.persisted());
    } catch {
      // Preserve previous isPersisted state if query fails
    }
  }

  const isOnline =
    epochBefore === connectivityEpoch
      ? readNavigatorOnline()
      : currentSnapshot.isOnline;

  return commitSnapshot(
    {
      isOnline,
      swState,
      isPersisted,
    },
    true,
  );
}

export function subscribeOfflineStatus(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    attachBrowserListeners();
    commitSnapshot(
      {
        ...currentSnapshot,
        isOnline: readNavigatorOnline(),
      },
      false,
    );
    void refreshOfflineStatus();
  }

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      detachBrowserListeners();
    }
  };
}

export function useOfflineStatus(): OfflineStatusSnapshot {
  return useSyncExternalStore(
    subscribeOfflineStatus,
    getOfflineSnapshot,
    getServerSnapshot,
  );
}
