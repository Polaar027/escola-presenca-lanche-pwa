import type { IDBPDatabase, IDBPObjectStore } from 'idb';
import type {
  AttendanceRecord,
  LocalDateString,
  Shift,
} from '../domain/types';
import { getDb, type EscolaDBSchema, type EscolaStoreName } from './db';

function cloneAttendanceForPersistence(
  record: AttendanceRecord,
): AttendanceRecord {
  const clean: AttendanceRecord = {
    id: record.id,
    studentId: record.studentId,
    studentNameSnapshot: record.studentNameSnapshot,
    studentEnrollmentSnapshot: record.studentEnrollmentSnapshot,
    studentClassSnapshot: record.studentClassSnapshot,
    studentShiftSnapshot: record.studentShiftSnapshot,
    date: record.date,
    shift: record.shift,
    checkedInAt: record.checkedInAt,
    method: record.method,
  };
  if (record.matchDistance !== undefined) {
    clean.matchDistance = record.matchDistance;
  }
  return clean;
}

export async function getAttendanceByIdInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'attendances', Mode>,
  id: string,
): Promise<AttendanceRecord | null> {
  const result = await store.get(id);
  return result ?? null;
}

export async function getAttendanceByUniqueKeyInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'attendances', Mode>,
  studentId: string,
  date: LocalDateString,
  shift: Shift,
): Promise<AttendanceRecord | null> {
  const result = await store
    .index('by_unique_entry')
    .get([studentId, date, shift]);
  return result ?? null;
}

export async function listAttendancesByDateInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'attendances', Mode>,
  date: LocalDateString,
): Promise<AttendanceRecord[]> {
  return store.index('by_date').getAll(date);
}

export async function listAttendancesByDateAndShiftInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'attendances', Mode>,
  date: LocalDateString,
  shift: Shift,
): Promise<AttendanceRecord[]> {
  return store.index('by_date_shift').getAll([date, shift]);
}

export async function listAllAttendancesInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'attendances', Mode>,
): Promise<AttendanceRecord[]> {
  return store.getAll();
}

export async function addAttendanceInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'attendances', 'readwrite'>,
  record: AttendanceRecord,
): Promise<AttendanceRecord> {
  const clean = cloneAttendanceForPersistence(record);
  await store.add(clean);
  return clean;
}

export async function putAttendanceInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'attendances', 'readwrite'>,
  record: AttendanceRecord,
): Promise<AttendanceRecord> {
  const clean = cloneAttendanceForPersistence(record);
  await store.put(clean);
  return clean;
}

export async function clearAttendancesInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'attendances', 'readwrite'>,
): Promise<void> {
  await store.clear();
}

export async function getAttendanceByUniqueKey(
  studentId: string,
  date: LocalDateString,
  shift: Shift,
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<AttendanceRecord | null> {
  const db = dbOverride ?? (await getDb());
  const tx = db.transaction('attendances', 'readonly');
  const result = await getAttendanceByUniqueKeyInStore(
    tx.store,
    studentId,
    date,
    shift,
  );
  await tx.done;
  return result;
}

export async function listAttendancesByDate(
  date: LocalDateString,
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<AttendanceRecord[]> {
  const db = dbOverride ?? (await getDb());
  const tx = db.transaction('attendances', 'readonly');
  const result = await listAttendancesByDateInStore(tx.store, date);
  await tx.done;
  return result;
}

export async function listAttendancesByDateAndShift(
  date: LocalDateString,
  shift: Shift,
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<AttendanceRecord[]> {
  const db = dbOverride ?? (await getDb());
  const tx = db.transaction('attendances', 'readonly');
  const result = await listAttendancesByDateAndShiftInStore(
    tx.store,
    date,
    shift,
  );
  await tx.done;
  return result;
}

export async function listAllAttendances(
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<AttendanceRecord[]> {
  const db = dbOverride ?? (await getDb());
  const tx = db.transaction('attendances', 'readonly');
  const result = await listAllAttendancesInStore(tx.store);
  await tx.done;
  return result;
}

export async function putAttendance(
  record: AttendanceRecord,
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<AttendanceRecord> {
  const db = dbOverride ?? (await getDb());
  const tx = db.transaction('attendances', 'readwrite');
  const saved = await putAttendanceInStore(tx.store, record);
  await tx.done;
  return saved;
}
