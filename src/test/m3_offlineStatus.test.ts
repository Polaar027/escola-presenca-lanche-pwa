// @vitest-environment jsdom
import { createElement } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkServiceWorkerReady,
  getOfflineSnapshot,
  getServerSnapshot,
  refreshOfflineStatus,
  requestPersistentStorage,
  useOfflineStatus,
} from '../services/pwa/offlineStatus';

function StatusProbe() {
  const status = useOfflineStatus();
  return createElement(
    'div',
    null,
    createElement(
      'span',
      { 'data-testid': 'online' },
      status.isOnline ? 'online' : 'offline',
    ),
    createElement('span', { 'data-testid': 'sw' }, status.swState),
    createElement(
      'span',
      { 'data-testid': 'persisted' },
      String(status.isPersisted),
    ),
  );
}

describe('offlineStatus service', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('returns referentially stable snapshots for useSyncExternalStore', () => {
    const snapA = getOfflineSnapshot();
    const snapB = getOfflineSnapshot();
    expect(Object.is(snapA, snapB)).toBe(true);

    const serverA = getServerSnapshot();
    const serverB = getServerSnapshot();
    expect(Object.is(serverA, serverB)).toBe(true);
    expect(serverA).toEqual({
      isOnline: true,
      swState: 'unsupported',
      isPersisted: null,
    });
  });

  it('reacts to browser online and offline events via useOfflineStatus', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);

    render(createElement(StatusProbe));
    expect(screen.getByTestId('online').textContent).toBe('online');

    await act(async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.getByTestId('online').textContent).toBe('offline');

    await act(async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.getByTestId('online').textContent).toBe('online');
  });

  it('checks service worker registration safely across states', async () => {
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn().mockResolvedValue(undefined),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        controller: null,
      },
    });
    expect(await checkServiceWorkerReady()).toBe('unregistered');

    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn().mockResolvedValue({ active: {} }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        controller: {},
      },
    });
    expect(await checkServiceWorkerReady()).toBe('ready');

    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn().mockRejectedValue(new Error('sw error')),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        controller: null,
      },
    });
    expect(await checkServiceWorkerReady()).toBe('unregistered');
  });

  it('handles navigator.storage.persist() true, false, and errors', async () => {
    const persistMock = vi.fn().mockResolvedValue(true);
    const persistedMock = vi.fn().mockResolvedValue(true);
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: {
        persist: persistMock,
        persisted: persistedMock,
      },
    });

    expect(await requestPersistentStorage()).toBe(true);
    expect(getOfflineSnapshot().isPersisted).toBe(true);

    persistMock.mockResolvedValueOnce(false);
    expect(await requestPersistentStorage()).toBe(false);
    expect(getOfflineSnapshot().isPersisted).toBe(false);

    persistMock.mockRejectedValueOnce(new Error('storage blocked'));
    expect(await requestPersistentStorage()).toBe(false);

    const refreshed = await refreshOfflineStatus();
    expect(refreshed.isPersisted).toBe(true);
  });
});
