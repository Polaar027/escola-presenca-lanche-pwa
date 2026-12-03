import type { IDBPDatabase } from 'idb';
import {
  BackupValidationError,
  buildBackupPayloadV1,
  parseAndValidateBackupJson,
} from '../domain/backupSchema';
import type {
  BackupImportMode,
  BackupImportSummary,
} from '../domain/contracts';
import type {
  ISOTimestamp,
  SnackRecord,
  SnackStatus,
  Student,
} from '../domain/types';
import {
  clearAttendancesInStore,
  listAllAttendancesInStore,
  putAttendanceInStore,
} from './attendanceRepo';
import { getDb, type EscolaDBSchema } from './db';
import {
  clearSettingsInStore,
  getRawSettingsInStore,
  listAllSettingsInStore,
  putSettingsInStore,
} from './settingsRepo';
import {
  clearSnacksInStore,
  listAllSnacksInStore,
  putSnackInStore,
} from './snackRepo';
import {
  clearStudentsInStore,
  getAllStudentsInStore,
  putStudentInStore,
} from './studentRepo';
import { syncChannel, type SyncChannelClient } from './syncChannel';

const SNACK_STATUS_RANK: Record<SnackStatus, number> = {
  not_requested: 0,
  requested: 1,
  delivered: 2,
  exceptional: 2,
};

function generateRecordId(): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return globalThis.crypto.randomUUID();
  }
  return `rec-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function areDescriptorsClose(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (Math.abs(a[i] - b[i]) > 1e-6) {
      return false;
    }
  }
  return true;
}

function mergeDescriptors(
  existing: readonly number[][],
  incoming: readonly number[][],
): number[][] {
  const merged = existing.map((d) => Array.from(d));
  for (const candidate of incoming) {
    const alreadyPresent = merged.some((current) =>
      areDescriptorsClose(current, candidate),
    );
    if (!alreadyPresent) {
      merged.push(Array.from(candidate));
    }
  }
  return merged;
}

export interface BackupServiceDeps {
  getDb?: () => Promise<IDBPDatabase<EscolaDBSchema>>;
  sync?: SyncChannelClient;
  generateId?: () => string;
}

export async function exportBackupJson(
  exportedAt?: ISOTimestamp,
  deps?: BackupServiceDeps,
): Promise<string> {
  const db = await (deps?.getDb ?? getDb)();
  const tx = db.transaction(
    ['students', 'attendances', 'snacks', 'settings'],
    'readonly',
  );

  const [students, attendances, snacks, settings] = await Promise.all([
    getAllStudentsInStore(tx.objectStore('students')),
    listAllAttendancesInStore(tx.objectStore('attendances')),
    listAllSnacksInStore(tx.objectStore('snacks')),
    listAllSettingsInStore(tx.objectStore('settings')),
  ]);

  await tx.done;

  const payload = buildBackupPayloadV1({
    students,
    attendances,
    snacks,
    settings,
    exportedAt,
  });

  return JSON.stringify(payload, null, 2);
}

export async function importBackupJson(
  rawJson: string,
  mode: BackupImportMode,
  deps?: BackupServiceDeps,
): Promise<BackupImportSummary> {
  if (mode !== 'replace' && mode !== 'merge') {
    throw new BackupValidationError(
      'Modo de importação inválido. Use "replace" ou "merge".',
    );
  }

  const payload = parseAndValidateBackupJson(rawJson);
  const db = await (deps?.getDb ?? getDb)();
  const sync = deps?.sync ?? syncChannel;
  const makeId = deps?.generateId ?? generateRecordId;

  if (mode === 'replace') {
    const tx = db.transaction(
      ['students', 'attendances', 'snacks', 'settings'],
      'readwrite',
    );
    // Pre-attach rejection handler so an async abort never triggers Node unhandledRejection
    tx.done.catch(() => undefined);
    const studentStore = tx.objectStore('students');
    const attendanceStore = tx.objectStore('attendances');
    const snackStore = tx.objectStore('snacks');
    const settingsStore = tx.objectStore('settings');

    try {
      await Promise.all([
        clearStudentsInStore(studentStore),
        clearAttendancesInStore(attendanceStore),
        clearSnacksInStore(snackStore),
        clearSettingsInStore(settingsStore),
      ]);

      for (const student of payload.data.students) {
        await studentStore.add(student);
      }
      for (const attendance of payload.data.attendances) {
        await attendanceStore.add(attendance);
      }
      for (const snack of payload.data.snacks) {
        await snackStore.add(snack);
      }
      for (const setting of payload.data.settings) {
        await settingsStore.add(setting);
      }

      await tx.done;
    } catch (err) {
      try {
        tx.abort();
      } catch {
        // Ignore if already aborted/finished
      }
      await tx.done.catch(() => undefined);
      throw err;
    }

    sync.emit('all');

    return {
      mode: 'replace',
      studentsImported: payload.data.students.length,
      attendancesImported: payload.data.attendances.length,
      snacksImported: payload.data.snacks.length,
      settingsUpdated: payload.data.settings.length > 0,
    };
  }

  // mode === 'merge'
  const tx = db.transaction(
    ['students', 'attendances', 'snacks', 'settings'],
    'readwrite',
  );
  // Pre-attach rejection handler so an async abort never triggers Node unhandledRejection
  tx.done.catch(() => undefined);
  const studentStore = tx.objectStore('students');
  const attendanceStore = tx.objectStore('attendances');
  const snackStore = tx.objectStore('snacks');
  const settingsStore = tx.objectStore('settings');

  let studentsImported = 0;
  let attendancesImported = 0;
  let snacksImported = 0;
  let settingsUpdated = false;

  try {
    const [
      existingStudents,
      existingAttendances,
      existingSnacks,
      existingSettings,
    ] = await Promise.all([
      getAllStudentsInStore(studentStore),
      listAllAttendancesInStore(attendanceStore),
      listAllSnacksInStore(snackStore),
      getRawSettingsInStore(settingsStore),
    ]);

    const existingById = new Map<string, Student>();
    const existingByEnrollment = new Map<string, Student>();
    for (const s of existingStudents) {
      existingById.set(s.id, s);
      existingByEnrollment.set(s.enrollmentNormalized, s);
    }

    const studentIdRemap = new Map<string, string>();

    for (const inc of payload.data.students) {
      const matchedByEnrollment = existingByEnrollment.get(
        inc.enrollmentNormalized,
      );
      const matchedById = existingById.get(inc.id);
      const match = matchedByEnrollment ?? matchedById;

      if (match) {
        studentIdRemap.set(inc.id, match.id);
        const mergedDescriptors = mergeDescriptors(
          match.descriptors,
          inc.descriptors,
        );
        const earliestCreatedAt =
          inc.createdAt < match.createdAt ? inc.createdAt : match.createdAt;
        const incomingIsNewer = inc.updatedAt > match.updatedAt;

        const enrollmentConflict =
          incomingIsNewer &&
          existingByEnrollment.has(inc.enrollmentNormalized) &&
          existingByEnrollment.get(inc.enrollmentNormalized)?.id !== match.id;

        const mergedStudent: Student =
          incomingIsNewer && !enrollmentConflict
            ? {
                id: match.id,
                name: inc.name,
                nameNormalized: inc.nameNormalized,
                enrollment: inc.enrollment,
                enrollmentNormalized: inc.enrollmentNormalized,
                className: inc.className,
                shift: inc.shift,
                descriptors: mergedDescriptors,
                active: inc.active,
                createdAt: earliestCreatedAt,
                updatedAt: inc.updatedAt,
              }
            : {
                id: match.id,
                name: match.name,
                nameNormalized: match.nameNormalized,
                enrollment: match.enrollment,
                enrollmentNormalized: match.enrollmentNormalized,
                className: match.className,
                shift: match.shift,
                descriptors: mergedDescriptors,
                active: match.active,
                createdAt: earliestCreatedAt,
                updatedAt: match.updatedAt,
              };

        const photoDataUrl = incomingIsNewer
          ? (inc.photoDataUrl ?? match.photoDataUrl)
          : (match.photoDataUrl ?? inc.photoDataUrl);
        if (photoDataUrl !== undefined) {
          mergedStudent.photoDataUrl = photoDataUrl;
        }

        if (
          incomingIsNewer &&
          !enrollmentConflict &&
          match.enrollmentNormalized !== inc.enrollmentNormalized
        ) {
          existingByEnrollment.delete(match.enrollmentNormalized);
        }

        const saved = await putStudentInStore(studentStore, mergedStudent);
        existingById.set(saved.id, saved);
        existingByEnrollment.set(saved.enrollmentNormalized, saved);
        studentsImported += 1;
      } else {
        const saved = await putStudentInStore(studentStore, inc);
        existingById.set(saved.id, saved);
        existingByEnrollment.set(saved.enrollmentNormalized, saved);
        studentsImported += 1;
      }
    }

    const existingAttKeys = new Set<string>(
      existingAttendances.map((a) => `${a.studentId}::${a.date}::${a.shift}`),
    );
    const existingAttIds = new Set<string>(existingAttendances.map((a) => a.id));

    for (const incAtt of payload.data.attendances) {
      const targetStudentId =
        studentIdRemap.get(incAtt.studentId) ?? incAtt.studentId;
      const key = `${targetStudentId}::${incAtt.date}::${incAtt.shift}`;
      if (existingAttKeys.has(key)) {
        continue;
      }

      let resolvedId = incAtt.id;
      if (existingAttIds.has(resolvedId)) {
        const deterministicId = `${targetStudentId}::${incAtt.date}::${incAtt.shift}`;
        resolvedId = existingAttIds.has(deterministicId)
          ? makeId()
          : deterministicId;
      }

      const toSave = {
        ...incAtt,
        id: resolvedId,
        studentId: targetStudentId,
      };
      await putAttendanceInStore(attendanceStore, toSave);
      existingAttKeys.add(key);
      existingAttIds.add(resolvedId);
      attendancesImported += 1;
    }

    const existingSnacksByKey = new Map<string, SnackRecord>();
    const existingSnackIds = new Set<string>();
    for (const s of existingSnacks) {
      existingSnacksByKey.set(`${s.studentId}::${s.date}::${s.shift}`, s);
      existingSnackIds.add(s.id);
    }

    for (const incSnack of payload.data.snacks) {
      const targetStudentId =
        studentIdRemap.get(incSnack.studentId) ?? incSnack.studentId;
      const key = `${targetStudentId}::${incSnack.date}::${incSnack.shift}`;
      const existing = existingSnacksByKey.get(key);

      if (!existing) {
        let resolvedId = incSnack.id;
        if (existingSnackIds.has(resolvedId)) {
          const deterministicId = `${targetStudentId}::${incSnack.date}::${incSnack.shift}`;
          resolvedId = existingSnackIds.has(deterministicId)
            ? makeId()
            : deterministicId;
        }
        const toSave: SnackRecord = {
          ...incSnack,
          id: resolvedId,
          studentId: targetStudentId,
        };
        const saved = await putSnackInStore(snackStore, toSave);
        existingSnacksByKey.set(key, saved);
        existingSnackIds.add(resolvedId);
        snacksImported += 1;
      } else if (
        SNACK_STATUS_RANK[incSnack.status] > SNACK_STATUS_RANK[existing.status]
      ) {
        const upgraded: SnackRecord = {
          id: existing.id,
          studentId: targetStudentId,
          studentNameSnapshot: existing.studentNameSnapshot,
          studentEnrollmentSnapshot: existing.studentEnrollmentSnapshot,
          studentClassSnapshot: existing.studentClassSnapshot,
          studentShiftSnapshot: existing.studentShiftSnapshot,
          date: existing.date,
          shift: existing.shift,
          status: incSnack.status,
          isExceptional: incSnack.isExceptional,
          updatedAt:
            incSnack.updatedAt > existing.updatedAt
              ? incSnack.updatedAt
              : existing.updatedAt,
        };
        const requestedAt = incSnack.requestedAt ?? existing.requestedAt;
        if (requestedAt !== undefined) {
          upgraded.requestedAt = requestedAt;
        }
        if (incSnack.deliveredAt !== undefined) {
          upgraded.deliveredAt = incSnack.deliveredAt;
        }
        if (incSnack.deliveryMethod !== undefined) {
          upgraded.deliveryMethod = incSnack.deliveryMethod;
        }
        if (incSnack.exceptionalNote !== undefined) {
          upgraded.exceptionalNote = incSnack.exceptionalNote;
        }

        const saved = await putSnackInStore(snackStore, upgraded);
        existingSnacksByKey.set(key, saved);
        snacksImported += 1;
      }
    }

    const incomingSettings = payload.data.settings[0];
    if (
      incomingSettings &&
      (!existingSettings ||
        incomingSettings.updatedAt > existingSettings.updatedAt)
    ) {
      await putSettingsInStore(settingsStore, incomingSettings);
      settingsUpdated = true;
    }

    await tx.done;
  } catch (err) {
    try {
      tx.abort();
    } catch {
      // Ignore if already aborted/finished
    }
    await tx.done.catch(() => undefined);
    throw err;
  }

  sync.emit('all');

  return {
    mode: 'merge',
    studentsImported,
    attendancesImported,
    snacksImported,
    settingsUpdated,
  };
}
