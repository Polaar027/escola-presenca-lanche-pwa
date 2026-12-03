import type { IDBPDatabase, IDBPObjectStore } from 'idb';
import type {
  LocalDateString,
  Shift,
  SnackRecord,
  SnackStatus,
} from '../domain/types';
import { getDb, type EscolaDBSchema, type EscolaStoreName } from './db';

function cloneSnackForPersistence(record: SnackRecord): SnackRecord {
  const clean: SnackRecord = {
    id: record.id,
    studentId: record.studentId,
    studentNameSnapshot: record.studentNameSnapshot,
    studentEnrollmentSnapshot: record.studentEnrollmentSnapshot,
    studentClassSnapshot: record.studentClassSnapshot,
    studentShiftSnapshot: record.studentShiftSnapshot,
    date: record.date,
    shift: record.shift,
    status: record.status,
    isExceptional: record.isExceptional,
    updatedAt: record.updatedAt,
  };
  if (record.requestedAt !== undefined) {
    clean.requestedAt = record.requestedAt;
  }
  if (record.deliveredAt !== undefined) {
    clean.deliveredAt = record.deliveredAt;
  }
  if (record.deliveryMethod !== undefined) {
    clean.deliveryMethod = record.deliveryMethod;
  }
  if (record.exceptionalNote !== undefined) {
    clean.exceptionalNote = record.exceptionalNote;
  }
  return clean;
}

export async function getSnackByIdInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'snacks', Mode>,
  id: string,
): Promise<SnackRecord | null> {
  const result = await store.get(id);
  return result ?? null;
}

export async function getSnackByUniqueKeyInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'snacks', Mode>,
  studentId: string,
  date: LocalDateString,
  shift: Shift,
): Promise<SnackRecord | null> {
  const result = await store
    .index('by_unique_snack')
    .get([studentId, date, shift]);
  return result ?? null;
}

export async function listSnacksByDateInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'snacks', Mode>,
  date: LocalDateString,
): Promise<SnackRecord[]> {
  return store.index('by_date').getAll(date);
}

export async function listSnacksByDateAndShiftInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'snacks', Mode>,
  date: LocalDateString,
  shift: Shift,
): Promise<SnackRecord[]> {
  return store.index('by_date_shift').getAll([date, shift]);
}

export async function listSnacksByStatusInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'snacks', Mode>,
  status: SnackStatus,
): Promise<SnackRecord[]> {
  return store.index('by_status').getAll(status);
}

export async function listAllSnacksInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'snacks', Mode>,
): Promise<SnackRecord[]> {
  return store.getAll();
}

export async function addSnackInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'snacks', 'readwrite'>,
  record: SnackRecord,
): Promise<SnackRecord> {
  const clean = cloneSnackForPersistence(record);
  await store.add(clean);
  return clean;
}

export async function putSnackInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'snacks', 'readwrite'>,
  record: SnackRecord,
): Promise<SnackRecord> {
  const clean = cloneSnackForPersistence(record);
  await store.put(clean);
  return clean;
}

export async function clearSnacksInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'snacks', 'readwrite'>,
): Promise<void> {
  await store.clear();
}

export async function getSnackByUniqueKey(
  studentId: string,
  date: LocalDateString,
  shift: Shift,
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<SnackRecord | null> {
  const db = dbOverride ?? (await getDb());
  const tx = db.transaction('snacks', 'readonly');
  const result = await getSnackByUniqueKeyInStore(
    tx.store,
    studentId,
    date,
    shift,
  );
  await tx.done;
  return result;
}

export async function listSnacksByDate(
  date: LocalDateString,
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<SnackRecord[]> {
  const db = dbOverride ?? (await getDb());
  const tx = db.transaction('snacks', 'readonly');
  const result = await listSnacksByDateInStore(tx.store, date);
  await tx.done;
  return result;
}

export async function listSnacksByDateAndShift(
  date: LocalDateString,
  shift: Shift,
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<SnackRecord[]> {
  const db = dbOverride ?? (await getDb());
  const tx = db.transaction('snacks', 'readonly');
  const result = await listSnacksByDateAndShiftInStore(tx.store, date, shift);
  await tx.done;
  return result;
}

export async function listAllSnacks(
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<SnackRecord[]> {
  const db = dbOverride ?? (await getDb());
  const tx = db.transaction('snacks', 'readonly');
  const result = await listAllSnacksInStore(tx.store);
  await tx.done;
  return result;
}

export async function putSnack(
  record: SnackRecord,
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<SnackRecord> {
  const db = dbOverride ?? (await getDb());
  const tx = db.transaction('snacks', 'readwrite');
  const saved = await putSnackInStore(tx.store, record);
  await tx.done;
  return saved;
}
