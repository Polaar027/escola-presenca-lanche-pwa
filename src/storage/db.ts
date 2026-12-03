import {
  deleteDB,
  openDB,
  wrap,
  type DBSchema,
  type IDBPDatabase,
  type StoreNames,
} from 'idb';
import type {
  AppSettings,
  AttendanceRecord,
  LocalDateString,
  Shift,
  SnackRecord,
  SnackStatus,
  Student,
} from '../domain/types';

export const DB_NAME = 'escola_presenca_lanche_db';
export const DB_VERSION = 1;

export interface EscolaDBSchema extends DBSchema {
  students: {
    key: string;
    value: Student;
    indexes: {
      by_enrollmentNormalized: string;
      by_shift: Shift;
    };
  };
  attendances: {
    key: string;
    value: AttendanceRecord;
    indexes: {
      by_unique_entry: [string, LocalDateString, Shift];
      by_date: LocalDateString;
      by_date_shift: [LocalDateString, Shift];
    };
  };
  snacks: {
    key: string;
    value: SnackRecord;
    indexes: {
      by_unique_snack: [string, LocalDateString, Shift];
      by_date: LocalDateString;
      by_date_shift: [LocalDateString, Shift];
      by_status: SnackStatus;
    };
  };
  settings: {
    key: AppSettings['key'];
    value: AppSettings;
  };
}

export type EscolaStoreName = StoreNames<EscolaDBSchema>;

let dbPromise: Promise<IDBPDatabase<EscolaDBSchema>> | null = null;
let customFactory: IDBFactory | null = null;

function upgradeDatabase(
  db: IDBPDatabase<EscolaDBSchema>,
  oldVersion: number,
): void {
  if (oldVersion < 1) {
    if (!db.objectStoreNames.contains('students')) {
      const studentStore = db.createObjectStore('students', { keyPath: 'id' });
      studentStore.createIndex(
        'by_enrollmentNormalized',
        'enrollmentNormalized',
        { unique: true },
      );
      studentStore.createIndex('by_shift', 'shift', { unique: false });
    }

    if (!db.objectStoreNames.contains('attendances')) {
      const attendanceStore = db.createObjectStore('attendances', {
        keyPath: 'id',
      });
      attendanceStore.createIndex(
        'by_unique_entry',
        ['studentId', 'date', 'shift'],
        { unique: true },
      );
      attendanceStore.createIndex('by_date', 'date', { unique: false });
      attendanceStore.createIndex('by_date_shift', ['date', 'shift'], {
        unique: false,
      });
    }

    if (!db.objectStoreNames.contains('snacks')) {
      const snackStore = db.createObjectStore('snacks', { keyPath: 'id' });
      snackStore.createIndex(
        'by_unique_snack',
        ['studentId', 'date', 'shift'],
        { unique: true },
      );
      snackStore.createIndex('by_date', 'date', { unique: false });
      snackStore.createIndex('by_date_shift', ['date', 'shift'], {
        unique: false,
      });
      snackStore.createIndex('by_status', 'status', { unique: false });
    }

    if (!db.objectStoreNames.contains('settings')) {
      db.createObjectStore('settings', { keyPath: 'key' });
    }
  }
}

function openWithCustomFactory(
  factory: IDBFactory,
): Promise<IDBPDatabase<EscolaDBSchema>> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      try {
        const db = wrap(request.result) as unknown as IDBPDatabase<EscolaDBSchema>;
        upgradeDatabase(db, event.oldVersion);
      } catch (err) {
        reject(err);
      }
    };

    request.onsuccess = () => {
      const rawDb = request.result;
      const wrappedDb = wrap(rawDb) as unknown as IDBPDatabase<EscolaDBSchema>;
      rawDb.onversionchange = () => {
        rawDb.close();
        dbPromise = null;
      };
      rawDb.onclose = () => {
        dbPromise = null;
      };
      resolve(wrappedDb);
    };

    request.onerror = () => {
      reject(request.error ?? new Error('Falha ao abrir IndexedDB.'));
    };

    request.onblocked = () => {
      reject(new Error('Abertura do IndexedDB bloqueada por outra conexão.'));
    };
  });
}

function openDatabase(): Promise<IDBPDatabase<EscolaDBSchema>> {
  if (customFactory) {
    return openWithCustomFactory(customFactory);
  }

  let openedDb: IDBPDatabase<EscolaDBSchema> | null = null;
  return openDB<EscolaDBSchema>(DB_NAME, DB_VERSION, {
    upgrade(db, oldVersion) {
      upgradeDatabase(db, oldVersion);
    },
    blocking(_currentVersion, _blockedVersion, event) {
      if (openedDb) {
        openedDb.close();
      } else {
        const target = event.target as IDBDatabase | null;
        target?.close();
      }
      dbPromise = null;
    },
    terminated() {
      dbPromise = null;
    },
  }).then((db) => {
    openedDb = db;
    return db;
  });
}

export function getDb(): Promise<IDBPDatabase<EscolaDBSchema>> {
  if (!dbPromise) {
    dbPromise = openDatabase().catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

export async function closeDb(): Promise<void> {
  const pending = dbPromise;
  dbPromise = null;
  if (!pending) {
    return;
  }
  try {
    const db = await pending;
    db.close();
  } catch {
    // Ignore errors when closing failed/aborted connections
  }
}

export async function setIdbFactoryForTests(
  factory: IDBFactory | null,
): Promise<void> {
  await closeDb();
  customFactory = factory;
}

function deleteWithCustomFactory(factory: IDBFactory): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = factory.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () =>
      reject(req.error ?? new Error('Falha ao apagar IndexedDB de teste.'));
    req.onblocked = () =>
      reject(new Error('Exclusão do IndexedDB de teste bloqueada.'));
  });
}

export async function resetDbForTests(): Promise<void> {
  await closeDb();
  if (customFactory) {
    await deleteWithCustomFactory(customFactory);
  } else {
    await deleteDB(DB_NAME);
  }
}

export const deleteDbForTests = resetDbForTests;
