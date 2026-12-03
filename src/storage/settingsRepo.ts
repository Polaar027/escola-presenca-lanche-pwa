import type { IDBPDatabase, IDBPObjectStore } from 'idb';
import {
  SchoolDomainError,
  assertValidOperationMode,
} from '../domain/attendanceRules';
import type { UpdateSettingsPatch } from '../domain/contracts';
import {
  DEFAULT_APP_SETTINGS_VALUES,
  type AppSettings,
  type ISOTimestamp,
} from '../domain/types';
import { getDb, type EscolaDBSchema, type EscolaStoreName } from './db';

export const APP_SETTINGS_KEY: AppSettings['key'] = 'app_settings';

export function buildDefaultSettings(nowIso?: ISOTimestamp): AppSettings {
  return {
    ...DEFAULT_APP_SETTINGS_VALUES,
    updatedAt: nowIso ?? new Date().toISOString(),
  };
}

export function validateAndApplySettingsPatch(
  current: AppSettings,
  patch: UpdateSettingsPatch,
  nowIso: ISOTimestamp,
): AppSettings {
  let matchThreshold = current.matchThreshold;
  if (patch.matchThreshold !== undefined) {
    if (
      typeof patch.matchThreshold !== 'number' ||
      !Number.isFinite(patch.matchThreshold) ||
      patch.matchThreshold < 0.3 ||
      patch.matchThreshold > 0.8
    ) {
      throw new SchoolDomainError(
        'VALIDATION_ERROR',
        'Limiar de reconhecimento (matchThreshold) deve estar entre 0.30 e 0.80.',
      );
    }
    matchThreshold = patch.matchThreshold;
  }

  let defaultShiftMode = current.defaultShiftMode;
  if (patch.defaultShiftMode !== undefined) {
    defaultShiftMode = assertValidOperationMode(patch.defaultShiftMode);
  }

  let schoolName = current.schoolName;
  if (patch.schoolName !== undefined) {
    if (typeof patch.schoolName !== 'string') {
      throw new SchoolDomainError(
        'VALIDATION_ERROR',
        'Nome da escola deve ser um texto válido.',
      );
    }
    const trimmed = patch.schoolName.trim();
    if (!trimmed) {
      throw new SchoolDomainError(
        'VALIDATION_ERROR',
        'Nome da escola não pode ficar em branco.',
      );
    }
    schoolName = trimmed;
  }

  let scanCooldownMs = current.scanCooldownMs;
  if (patch.scanCooldownMs !== undefined) {
    if (
      typeof patch.scanCooldownMs !== 'number' ||
      !Number.isFinite(patch.scanCooldownMs) ||
      patch.scanCooldownMs < 0
    ) {
      throw new SchoolDomainError(
        'VALIDATION_ERROR',
        'Tempo de espera entre leituras (scanCooldownMs) deve ser um número >= 0.',
      );
    }
    scanCooldownMs = patch.scanCooldownMs;
  }

  return {
    key: APP_SETTINGS_KEY,
    matchThreshold,
    defaultShiftMode,
    schoolName,
    scanCooldownMs,
    updatedAt: nowIso,
  };
}

export async function getRawSettingsInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'settings', Mode>,
): Promise<AppSettings | null> {
  const existing = await store.get(APP_SETTINGS_KEY);
  return existing ?? null;
}

export async function getSettingsInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'settings', Mode>,
  nowIso?: ISOTimestamp,
): Promise<AppSettings> {
  const existing = await store.get(APP_SETTINGS_KEY);
  if (existing) {
    return existing;
  }
  return buildDefaultSettings(nowIso);
}

export async function listAllSettingsInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'settings', Mode>,
): Promise<AppSettings[]> {
  return store.getAll();
}

export async function putSettingsInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'settings', 'readwrite'>,
  settings: AppSettings,
): Promise<AppSettings> {
  const clean: AppSettings = {
    key: APP_SETTINGS_KEY,
    matchThreshold: settings.matchThreshold,
    defaultShiftMode: settings.defaultShiftMode,
    schoolName: settings.schoolName,
    scanCooldownMs: settings.scanCooldownMs,
    updatedAt: settings.updatedAt,
  };
  await store.put(clean);
  return clean;
}

export async function clearSettingsInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'settings', 'readwrite'>,
): Promise<void> {
  await store.clear();
}

export async function getSettings(
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<AppSettings> {
  const db = dbOverride ?? (await getDb());
  const tx = db.transaction('settings', 'readonly');
  const settings = await getSettingsInStore(tx.store);
  await tx.done;
  return settings;
}

export async function putSettings(
  settings: AppSettings,
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<AppSettings> {
  const db = dbOverride ?? (await getDb());
  const tx = db.transaction('settings', 'readwrite');
  const saved = await putSettingsInStore(tx.store, settings);
  await tx.done;
  return saved;
}

export async function updateSettings(
  patch: UpdateSettingsPatch,
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<AppSettings> {
  const db = dbOverride ?? (await getDb());
  const nowIso = new Date().toISOString();
  const tx = db.transaction('settings', 'readwrite');
  const current = await getSettingsInStore(tx.store, nowIso);
  const next = validateAndApplySettingsPatch(current, patch, nowIso);
  await putSettingsInStore(tx.store, next);
  await tx.done;
  return next;
}
