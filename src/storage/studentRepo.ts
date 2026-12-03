import type { IDBPDatabase, IDBPObjectStore } from 'idb';
import type { Shift, Student } from '../domain/types';
import { getDb, type EscolaDBSchema, type EscolaStoreName } from './db';

function cloneStudentForPersistence(student: Student): Student {
  const clean: Student = {
    id: student.id,
    name: student.name,
    nameNormalized: student.nameNormalized,
    enrollment: student.enrollment,
    enrollmentNormalized: student.enrollmentNormalized,
    className: student.className,
    shift: student.shift,
    descriptors: student.descriptors.map((d) => Array.from(d)),
    active: student.active,
    createdAt: student.createdAt,
    updatedAt: student.updatedAt,
  };
  if (student.photoDataUrl !== undefined) {
    clean.photoDataUrl = student.photoDataUrl;
  }
  return clean;
}

export async function getStudentByIdInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'students', Mode>,
  id: string,
): Promise<Student | null> {
  const result = await store.get(id);
  return result ?? null;
}

export async function getStudentByEnrollmentInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'students', Mode>,
  enrollmentNormalized: string,
): Promise<Student | null> {
  const result = await store
    .index('by_enrollmentNormalized')
    .get(enrollmentNormalized);
  return result ?? null;
}

export async function getAllStudentsInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'students', Mode>,
): Promise<Student[]> {
  return store.getAll();
}

export async function getStudentsByShiftInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
  Mode extends IDBTransactionMode,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'students', Mode>,
  shift: Shift,
): Promise<Student[]> {
  return store.index('by_shift').getAll(shift);
}

export async function putStudentInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'students', 'readwrite'>,
  student: Student,
): Promise<Student> {
  const clean = cloneStudentForPersistence(student);
  await store.put(clean);
  return clean;
}

export async function deleteStudentInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'students', 'readwrite'>,
  id: string,
): Promise<void> {
  await store.delete(id);
}

export async function clearStudentsInStore<
  TxStores extends ArrayLike<EscolaStoreName>,
>(
  store: IDBPObjectStore<EscolaDBSchema, TxStores, 'students', 'readwrite'>,
): Promise<void> {
  await store.clear();
}

export async function getStudentById(
  id: string,
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<Student | null> {
  const db = dbOverride ?? (await getDb());
  const tx = db.transaction('students', 'readonly');
  const result = await getStudentByIdInStore(tx.store, id);
  await tx.done;
  return result;
}

export async function getStudentByEnrollment(
  enrollmentNormalized: string,
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<Student | null> {
  const db = dbOverride ?? (await getDb());
  const tx = db.transaction('students', 'readonly');
  const result = await getStudentByEnrollmentInStore(
    tx.store,
    enrollmentNormalized,
  );
  await tx.done;
  return result;
}

export async function listAllStudents(
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<Student[]> {
  const db = dbOverride ?? (await getDb());
  const tx = db.transaction('students', 'readonly');
  const result = await getAllStudentsInStore(tx.store);
  await tx.done;
  return result;
}

export async function putStudent(
  student: Student,
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<Student> {
  const db = dbOverride ?? (await getDb());
  const tx = db.transaction('students', 'readwrite');
  const saved = await putStudentInStore(tx.store, student);
  await tx.done;
  return saved;
}

export async function deleteStudentRecord(
  id: string,
  dbOverride?: IDBPDatabase<EscolaDBSchema>,
): Promise<void> {
  const db = dbOverride ?? (await getDb());
  const tx = db.transaction('students', 'readwrite');
  await deleteStudentInStore(tx.store, id);
  await tx.done;
}
