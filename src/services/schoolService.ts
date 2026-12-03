import type { IDBPDatabase } from 'idb';
import {
  SchoolDomainError,
  assertUniqueEnrollment,
  assertValidLocalDate,
  assertValidMethod,
  assertValidOperationMode,
  assertValidShiftFilter,
  evaluatePortariaEntry,
  validateAndApplyStudentPatch,
  validateAndBuildStudent,
} from '../domain/attendanceRules';
import type {
  BackupImportMode,
  BackupImportSummary,
  ConfirmSnackPickupInput,
  CreateStudentInput,
  ISchoolService,
  KitchenDashboardData,
  PortariaEntryInput,
  PortariaEntryResult,
  ReleaseExceptionalSnackInput,
  SnackLookupResult,
  SnackPickupResult,
  StudentListFilter,
  StudentSearchOptions,
  UpdateSettingsPatch,
  UpdateStudentPatch,
} from '../domain/contracts';
import { resolveEffectiveShift } from '../domain/dateShift';
import { computeKitchenDashboard } from '../domain/kitchenSummary';
import { filterStudents, searchStudentsList } from '../domain/search';
import {
  evaluateConfirmSnackPickup,
  evaluateReleaseExceptionalSnack,
  evaluateSnackLookup,
  resolvePickupContext,
  type SnackResolutionContext,
} from '../domain/snackRules';
import type {
  AppSettings,
  AttendanceRecord,
  ISOTimestamp,
  LocalDateString,
  ShiftFilter,
  ShiftOperationMode,
  SnackRecord,
  Student,
} from '../domain/types';
import {
  addAttendanceInStore,
  getAttendanceByUniqueKeyInStore,
  listAttendancesByDateAndShiftInStore,
  listAttendancesByDateInStore,
} from '../storage/attendanceRepo';
import {
  exportBackupJson as exportBackupJsonFromDb,
  importBackupJson as importBackupJsonToDb,
} from '../storage/backupService';
import { getDb, type EscolaDBSchema } from '../storage/db';
import {
  getSettingsInStore,
  putSettingsInStore,
  validateAndApplySettingsPatch,
} from '../storage/settingsRepo';
import {
  getSnackByUniqueKeyInStore,
  listSnacksByDateAndShiftInStore,
  listSnacksByDateInStore,
  putSnackInStore,
} from '../storage/snackRepo';
import {
  deleteStudentInStore,
  getAllStudentsInStore,
  getStudentByEnrollmentInStore,
  getStudentByIdInStore,
  putStudentInStore,
} from '../storage/studentRepo';
import {
  syncChannel,
  type SyncChannelClient,
  type SyncEntityScope,
} from '../storage/syncChannel';
import { pushE2EEDeviceSnapshot } from './sync/e2eeSyncClient';

export interface SchoolServiceDeps {
  getDb?: () => Promise<IDBPDatabase<EscolaDBSchema>>;
  sync?: SyncChannelClient;
  now?: () => ISOTimestamp;
  generateId?: () => string;
}

function defaultNow(): ISOTimestamp {
  return new Date().toISOString();
}

function defaultGenerateId(): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return globalThis.crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function abortTransactionQuietly(
  tx: { abort: () => void; done: Promise<unknown> },
): Promise<void> {
  try {
    tx.abort();
  } catch {
    // Ignore if transaction already committed or aborted
  }
  await tx.done.catch(() => undefined);
}

export function createSchoolService(deps?: SchoolServiceDeps): ISchoolService {
  const resolveDb = deps?.getDb ?? getDb;
  const sync = deps?.sync ?? syncChannel;
  const now = deps?.now ?? defaultNow;
  const makeId = deps?.generateId ?? defaultGenerateId;

  const localListeners = new Set<() => void>();
  let unsubscribeRemoteSync: (() => void) | null = null;

  function notifyLocalListeners(): void {
    for (const listener of [...localListeners]) {
      try {
        listener();
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  function notifyMutation(scope: SyncEntityScope): void {
    sync.emit(scope);
    notifyLocalListeners();
    if (scope !== 'settings') {
      void pushE2EEDeviceSnapshot();
    }
  }

  function ensureRemoteBridge(): void {
    if (!unsubscribeRemoteSync && localListeners.size > 0) {
      unsubscribeRemoteSync = sync.subscribe(() => {
        notifyLocalListeners();
      });
    }
  }

  function cleanupRemoteBridgeIfUnused(): void {
    if (unsubscribeRemoteSync && localListeners.size === 0) {
      unsubscribeRemoteSync();
      unsubscribeRemoteSync = null;
    }
  }

  async function resolvePickupContextInTx(params: {
    student: Student;
    date: LocalDateString;
    operationMode: ShiftOperationMode;
    attendanceStore: Parameters<typeof getAttendanceByUniqueKeyInStore>[0];
    snackStore: Parameters<typeof getSnackByUniqueKeyInStore>[0];
  }): Promise<SnackResolutionContext> {
    const base = resolveEffectiveShift(
      params.student.shift,
      params.operationMode,
    );

    const [primarySnack, primaryAttendance] = await Promise.all([
      getSnackByUniqueKeyInStore(
        params.snackStore,
        params.student.id,
        params.date,
        base.effectiveShift,
      ),
      getAttendanceByUniqueKeyInStore(
        params.attendanceStore,
        params.student.id,
        params.date,
        base.effectiveShift,
      ),
    ]);

    let fallbackSnack: SnackRecord | null = null;
    let fallbackAttendance: AttendanceRecord | null = null;

    if (
      primarySnack === null &&
      params.student.shift === 'integral' &&
      base.effectiveShift !== 'integral'
    ) {
      [fallbackSnack, fallbackAttendance] = await Promise.all([
        getSnackByUniqueKeyInStore(
          params.snackStore,
          params.student.id,
          params.date,
          'integral',
        ),
        getAttendanceByUniqueKeyInStore(
          params.attendanceStore,
          params.student.id,
          params.date,
          'integral',
        ),
      ]);
    }

    return resolvePickupContext({
      student: params.student,
      date: params.date,
      operationMode: params.operationMode,
      primarySnack,
      primaryAttendance,
      fallbackSnack,
      fallbackAttendance,
    });
  }

  return {
    async listStudents(filter?: StudentListFilter): Promise<Student[]> {
      const db = await resolveDb();
      const tx = db.transaction('students', 'readonly');
      const all = await getAllStudentsInStore(tx.store);
      await tx.done;
      return filterStudents(all, filter);
    },

    async getStudentById(id: string): Promise<Student | null> {
      if (typeof id !== 'string' || id.trim().length === 0) {
        return null;
      }
      const db = await resolveDb();
      const tx = db.transaction('students', 'readonly');
      const student = await getStudentByIdInStore(tx.store, id);
      await tx.done;
      return student;
    },

    async createStudent(input: CreateStudentInput): Promise<Student> {
      const candidate = validateAndBuildStudent(input, makeId(), now());
      const db = await resolveDb();
      const tx = db.transaction('students', 'readwrite');
      let saved: Student;

      try {
        const duplicate = await getStudentByEnrollmentInStore(
          tx.store,
          candidate.enrollmentNormalized,
        );
        assertUniqueEnrollment(candidate.enrollmentNormalized, duplicate);
        saved = await putStudentInStore(tx.store, candidate);
        await tx.done;
      } catch (err) {
        await abortTransactionQuietly(tx);
        throw err;
      }

      notifyMutation('students');
      return saved;
    },

    async updateStudent(
      id: string,
      patch: UpdateStudentPatch,
    ): Promise<Student> {
      if (typeof id !== 'string' || id.trim().length === 0) {
        throw new SchoolDomainError(
          'STUDENT_NOT_FOUND',
          'Aluno não encontrado.',
        );
      }
      const db = await resolveDb();
      const tx = db.transaction('students', 'readwrite');
      let saved: Student;

      try {
        const existing = await getStudentByIdInStore(tx.store, id);
        if (!existing) {
          throw new SchoolDomainError(
            'STUDENT_NOT_FOUND',
            `Aluno com ID "${id}" não encontrado.`,
          );
        }

        const updated = validateAndApplyStudentPatch(existing, patch, now());
        const collision = await getStudentByEnrollmentInStore(
          tx.store,
          updated.enrollmentNormalized,
        );
        assertUniqueEnrollment(updated.enrollmentNormalized, collision, id);
        saved = await putStudentInStore(tx.store, updated);
        await tx.done;
      } catch (err) {
        await abortTransactionQuietly(tx);
        throw err;
      }

      notifyMutation('students');
      return saved;
    },

    async deleteStudent(id: string): Promise<void> {
      if (typeof id !== 'string' || id.trim().length === 0) {
        return;
      }
      const db = await resolveDb();
      const tx = db.transaction('students', 'readwrite');
      let deleted = false;

      try {
        const existing = await getStudentByIdInStore(tx.store, id);
        if (existing) {
          await deleteStudentInStore(tx.store, id);
          deleted = true;
        }
        await tx.done;
      } catch (err) {
        await abortTransactionQuietly(tx);
        throw err;
      }

      if (deleted) {
        notifyMutation('students');
      }
    },

    async searchStudents(
      query: string,
      options?: StudentSearchOptions,
    ): Promise<Student[]> {
      const db = await resolveDb();
      const tx = db.transaction('students', 'readonly');
      const all = await getAllStudentsInStore(tx.store);
      await tx.done;
      return searchStudentsList(all, query, options);
    },

    async registerPortariaEntry(
      input: PortariaEntryInput,
    ): Promise<PortariaEntryResult> {
      const validDate = assertValidLocalDate(input.date);
      const validMode = assertValidOperationMode(input.operationMode);
      const validMethod = assertValidMethod(input.method);

      if (typeof input.studentId !== 'string' || !input.studentId.trim()) {
        throw new SchoolDomainError(
          'STUDENT_NOT_FOUND',
          'Aluno não encontrado.',
        );
      }

      const db = await resolveDb();
      const tx = db.transaction(
        ['students', 'attendances', 'snacks'],
        'readwrite',
      );
      const studentStore = tx.objectStore('students');
      const attendanceStore = tx.objectStore('attendances');
      const snackStore = tx.objectStore('snacks');

      let evaluated: ReturnType<typeof evaluatePortariaEntry>;

      try {
        const student = await getStudentByIdInStore(
          studentStore,
          input.studentId,
        );
        if (!student) {
          throw new SchoolDomainError(
            'STUDENT_NOT_FOUND',
            `Aluno com ID "${input.studentId}" não encontrado.`,
          );
        }

        const resolution = resolveEffectiveShift(student.shift, validMode);
        const [existingAttendance, existingSnack] = await Promise.all([
          getAttendanceByUniqueKeyInStore(
            attendanceStore,
            student.id,
            validDate,
            resolution.effectiveShift,
          ),
          getSnackByUniqueKeyInStore(
            snackStore,
            student.id,
            validDate,
            resolution.effectiveShift,
          ),
        ]);

        evaluated = evaluatePortariaEntry({
          student,
          date: validDate,
          operationMode: validMode,
          wantsSnack: input.wantsSnack,
          method: validMethod,
          matchDistance: input.matchDistance,
          allowSnackUpdate: input.allowSnackUpdate,
          existingAttendance,
          existingSnack,
          now: now(),
          newAttendanceId: makeId(),
          newSnackId: makeId(),
        });

        if (evaluated.persistAttendance) {
          await addAttendanceInStore(
            attendanceStore,
            evaluated.result.attendance,
          );
        }
        if (evaluated.persistSnack) {
          await putSnackInStore(snackStore, evaluated.result.snack);
        }

        await tx.done;
      } catch (err) {
        await abortTransactionQuietly(tx);
        throw err;
      }

      if (evaluated.persistAttendance || evaluated.persistSnack) {
        const scope: SyncEntityScope =
          evaluated.persistAttendance && evaluated.persistSnack
            ? 'all'
            : evaluated.persistAttendance
              ? 'attendances'
              : 'snacks';
        notifyMutation(scope);
      }

      return evaluated.result;
    },

    async getSnackStatusForPickup(
      studentId: string,
      date: LocalDateString,
      operationMode: ShiftOperationMode,
    ): Promise<SnackLookupResult> {
      const validDate = assertValidLocalDate(date);
      const validMode = assertValidOperationMode(operationMode);

      if (typeof studentId !== 'string' || !studentId.trim()) {
        throw new SchoolDomainError(
          'STUDENT_NOT_FOUND',
          'Aluno não encontrado.',
        );
      }

      const db = await resolveDb();
      const tx = db.transaction(
        ['students', 'attendances', 'snacks'],
        'readonly',
      );
      const studentStore = tx.objectStore('students');
      const attendanceStore = tx.objectStore('attendances');
      const snackStore = tx.objectStore('snacks');

      const student = await getStudentByIdInStore(studentStore, studentId);
      if (!student) {
        await tx.done;
        throw new SchoolDomainError(
          'STUDENT_NOT_FOUND',
          `Aluno com ID "${studentId}" não encontrado.`,
        );
      }

      const context = await resolvePickupContextInTx({
        student,
        date: validDate,
        operationMode: validMode,
        attendanceStore,
        snackStore,
      });

      await tx.done;
      return evaluateSnackLookup(context);
    },

    async confirmSnackPickup(
      input: ConfirmSnackPickupInput,
    ): Promise<SnackPickupResult> {
      const validDate = assertValidLocalDate(input.date);
      const validMode = assertValidOperationMode(input.operationMode);
      const validMethod = assertValidMethod(input.method);

      if (typeof input.studentId !== 'string' || !input.studentId.trim()) {
        throw new SchoolDomainError(
          'STUDENT_NOT_FOUND',
          'Aluno não encontrado.',
        );
      }

      const db = await resolveDb();
      const tx = db.transaction(
        ['students', 'attendances', 'snacks'],
        'readwrite',
      );
      const studentStore = tx.objectStore('students');
      const attendanceStore = tx.objectStore('attendances');
      const snackStore = tx.objectStore('snacks');

      let evaluated: ReturnType<typeof evaluateConfirmSnackPickup>;

      try {
        const student = await getStudentByIdInStore(
          studentStore,
          input.studentId,
        );
        if (!student) {
          throw new SchoolDomainError(
            'STUDENT_NOT_FOUND',
            `Aluno com ID "${input.studentId}" não encontrado.`,
          );
        }

        const context = await resolvePickupContextInTx({
          student,
          date: validDate,
          operationMode: validMode,
          attendanceStore,
          snackStore,
        });

        evaluated = evaluateConfirmSnackPickup(context, validMethod, now());

        if (evaluated.updatedSnack !== null) {
          await putSnackInStore(snackStore, evaluated.updatedSnack);
        }

        await tx.done;
      } catch (err) {
        await abortTransactionQuietly(tx);
        throw err;
      }

      if (evaluated.updatedSnack !== null) {
        notifyMutation('snacks');
      }

      return evaluated.result;
    },

    async releaseExceptionalSnack(
      input: ReleaseExceptionalSnackInput,
    ): Promise<SnackPickupResult> {
      const validDate = assertValidLocalDate(input.date);
      const validMode = assertValidOperationMode(input.operationMode);
      const validMethod = assertValidMethod(input.method);

      if (typeof input.studentId !== 'string' || !input.studentId.trim()) {
        throw new SchoolDomainError(
          'STUDENT_NOT_FOUND',
          'Aluno não encontrado.',
        );
      }

      const db = await resolveDb();
      const tx = db.transaction(
        ['students', 'attendances', 'snacks'],
        'readwrite',
      );
      const studentStore = tx.objectStore('students');
      const attendanceStore = tx.objectStore('attendances');
      const snackStore = tx.objectStore('snacks');

      let evaluated: ReturnType<typeof evaluateReleaseExceptionalSnack>;

      try {
        const student = await getStudentByIdInStore(
          studentStore,
          input.studentId,
        );
        if (!student) {
          throw new SchoolDomainError(
            'STUDENT_NOT_FOUND',
            `Aluno com ID "${input.studentId}" não encontrado.`,
          );
        }

        const context = await resolvePickupContextInTx({
          student,
          date: validDate,
          operationMode: validMode,
          attendanceStore,
          snackStore,
        });

        evaluated = evaluateReleaseExceptionalSnack(context, {
          method: validMethod,
          note: input.note,
          now: now(),
          newSnackId: makeId(),
        });

        if (evaluated.snackToPersist !== null) {
          await putSnackInStore(snackStore, evaluated.snackToPersist);
        }

        await tx.done;
      } catch (err) {
        await abortTransactionQuietly(tx);
        throw err;
      }

      if (evaluated.snackToPersist !== null) {
        notifyMutation('snacks');
      }

      return evaluated.result;
    },

    async getKitchenDashboard(
      date: LocalDateString,
      shiftFilter: ShiftFilter,
    ): Promise<KitchenDashboardData> {
      const validDate = assertValidLocalDate(date);
      const validShiftFilter = assertValidShiftFilter(shiftFilter);

      const db = await resolveDb();
      const tx = db.transaction(['attendances', 'snacks'], 'readonly');
      const attendanceStore = tx.objectStore('attendances');
      const snackStore = tx.objectStore('snacks');

      const [attendances, snacks] = await Promise.all([
        validShiftFilter === 'todos'
          ? listAttendancesByDateInStore(attendanceStore, validDate)
          : listAttendancesByDateAndShiftInStore(
              attendanceStore,
              validDate,
              validShiftFilter,
            ),
        validShiftFilter === 'todos'
          ? listSnacksByDateInStore(snackStore, validDate)
          : listSnacksByDateAndShiftInStore(
              snackStore,
              validDate,
              validShiftFilter,
            ),
      ]);

      await tx.done;

      return computeKitchenDashboard(
        validDate,
        validShiftFilter,
        attendances,
        snacks,
      );
    },

    async getSettings(): Promise<AppSettings> {
      const db = await resolveDb();
      const tx = db.transaction('settings', 'readonly');
      const settings = await getSettingsInStore(tx.store, now());
      await tx.done;
      return settings;
    },

    async updateSettings(patch: UpdateSettingsPatch): Promise<AppSettings> {
      const db = await resolveDb();
      const currentNow = now();
      const tx = db.transaction('settings', 'readwrite');
      let saved: AppSettings;

      try {
        const current = await getSettingsInStore(tx.store, currentNow);
        const next = validateAndApplySettingsPatch(current, patch, currentNow);
        saved = await putSettingsInStore(tx.store, next);
        await tx.done;
      } catch (err) {
        await abortTransactionQuietly(tx);
        throw err;
      }

      notifyMutation('settings');
      return saved;
    },

    async exportBackupJson(): Promise<string> {
      return exportBackupJsonFromDb(now(), {
        getDb: resolveDb,
      });
    },

    async importBackupJson(
      rawJson: string,
      mode: BackupImportMode,
    ): Promise<BackupImportSummary> {
      const summary = await importBackupJsonToDb(rawJson, mode, {
        getDb: resolveDb,
        sync,
        generateId: makeId,
      });
      notifyLocalListeners();
      return summary;
    },

    subscribe(listener: () => void): () => void {
      localListeners.add(listener);
      ensureRemoteBridge();
      return () => {
        localListeners.delete(listener);
        cleanupRemoteBridgeIfUnused();
      };
    },
  };
}

export const schoolService: ISchoolService = createSchoolService();
