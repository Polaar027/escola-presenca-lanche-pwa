import type { IDBPObjectStore } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACKUP_APP_ID,
  BACKUP_SCHEMA_VERSION,
  BackupValidationError,
  buildBackupPayloadV1,
  parseAndValidateBackupJson,
} from '../domain/backupSchema';
import type {
  AppSettings,
  AttendanceRecord,
  BackupPayloadV1,
  SnackRecord,
  Student,
} from '../domain/types';
import { schoolService } from '../services/schoolService';
import { exportBackupJson, importBackupJson } from '../storage/backupService';
import {
  closeDb,
  getDb,
  resetDbForTests,
  type EscolaDBSchema,
} from '../storage/db';

function makeDescriptor128(seed: number): number[] {
  return Array.from({ length: 128 }, (_, i) =>
    Number((Math.sin(seed * 11 + i * 0.23) * 0.3).toFixed(6)),
  );
}

describe('M2 Backup Schema, Export & Replace/Merge Import', () => {
  beforeEach(async () => {
    await resetDbForTests();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await closeDb();
  });

  it('exports valid BackupPayloadV1 converting Float32Array descriptors to finite number[][] arrays', async () => {
    const db = await getDb();
    const now = '2026-11-17T12:00:00.000Z';
    const rawVec = makeDescriptor128(5);
    // Simulate a student record whose descriptor arrived as Float32Array in storage
    const tx = db.transaction('students', 'readwrite');
    await tx.store.put({
      id: 'stu-f32',
      name: 'Lucas Vetor',
      nameNormalized: 'lucas vetor',
      enrollment: 'LV-01',
      enrollmentNormalized: 'lv-01',
      className: '4º A',
      shift: 'manha',
      descriptors: [new Float32Array(rawVec) as unknown as number[]],
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    await tx.done;

    const rawJson = await schoolService.exportBackupJson();
    const parsed = JSON.parse(rawJson) as BackupPayloadV1;

    expect(parsed.app).toBe(BACKUP_APP_ID);
    expect(parsed.schemaVersion).toBe(BACKUP_SCHEMA_VERSION);
    expect(parsed.data.students).toHaveLength(1);
    expect(Array.isArray(parsed.data.students[0].descriptors[0])).toBe(true);
    expect(parsed.data.students[0].descriptors[0]).toHaveLength(128);
    expect(
      parsed.data.students[0].descriptors[0].every(
        (v) => typeof v === 'number' && Number.isFinite(v),
      ),
    ).toBe(true);
  });

  it('AC (persistence & portability): completes full export -> replace import round-trip without losing students, descriptors, attendances, snacks, or settings', async () => {
    const s1 = await schoolService.createStudent({
      name: 'Clara Mendes',
      enrollment: 'CM-001',
      className: '3º A',
      shift: 'manha',
      descriptors: [makeDescriptor128(1), makeDescriptor128(2)],
      photoDataUrl: 'data:image/jpeg;base64,abc123',
    });
    const s2 = await schoolService.createStudent({
      name: 'Mateus Integral',
      enrollment: 'MI-002',
      className: '3º B',
      shift: 'integral',
      descriptors: [makeDescriptor128(3)],
    });

    await schoolService.updateSettings({
      schoolName: 'Escola Estadual Centro',
      matchThreshold: 0.52,
      defaultShiftMode: 'manha',
      scanCooldownMs: 4000,
    });

    const date = '2026-11-17';
    await schoolService.registerPortariaEntry({
      studentId: s1.id,
      date,
      operationMode: 'auto',
      wantsSnack: true,
      method: 'face',
      matchDistance: 0.19,
    });
    await schoolService.confirmSnackPickup({
      studentId: s1.id,
      date,
      operationMode: 'auto',
      method: 'face',
    });

    await schoolService.registerPortariaEntry({
      studentId: s2.id,
      date,
      operationMode: 'manha',
      wantsSnack: false,
      method: 'manual',
    });
    await schoolService.releaseExceptionalSnack({
      studentId: s2.id,
      date,
      operationMode: 'manha',
      method: 'manual',
      note: 'Liberação teste',
    });

    const exportedJson = await schoolService.exportBackupJson();

    // Dirty the database with unrelated records before replace
    await resetDbForTests();
    const stale = await schoolService.createStudent({
      name: 'Aluno Temporário',
      enrollment: 'TEMP-999',
      className: '9º Z',
      shift: 'tarde',
    });
    await schoolService.registerPortariaEntry({
      studentId: stale.id,
      date: '2026-11-10',
      operationMode: 'auto',
      wantsSnack: true,
      method: 'manual',
    });

    const summary = await schoolService.importBackupJson(exportedJson, 'replace');
    expect(summary).toEqual({
      mode: 'replace',
      studentsImported: 2,
      attendancesImported: 2,
      snacksImported: 2,
      settingsUpdated: true,
    });

    expect(await schoolService.getStudentById(stale.id)).toBeNull();
    const restoredStudents = await schoolService.listStudents();
    expect(restoredStudents).toHaveLength(2);
    const restoredS1 = await schoolService.getStudentById(s1.id);
    expect(restoredS1?.descriptors).toHaveLength(2);
    expect(restoredS1?.photoDataUrl).toBe('data:image/jpeg;base64,abc123');

    const restoredSettings = await schoolService.getSettings();
    expect(restoredSettings.schoolName).toBe('Escola Estadual Centro');
    expect(restoredSettings.matchThreshold).toBe(0.52);

    const dash = await schoolService.getKitchenDashboard(date, 'todos');
    expect(dash.counts).toEqual({
      presentCount: 2,
      requestedForecastCount: 1,
      deliveredNormalCount: 1,
      deliveredExceptionalCount: 1,
      deliveredTotalCount: 2,
      pendingCount: 0,
    });

    // Re-export should remain structurally valid
    const reExported = parseAndValidateBackupJson(
      await schoolService.exportBackupJson(),
    );
    expect(reExported.data.students).toHaveLength(2);
    expect(reExported.data.attendances).toHaveLength(2);
    expect(reExported.data.snacks).toHaveLength(2);
  });

  it('merges backups safely: remaps student IDs by enrollmentNormalized, unions descriptors, deduplicates attendances, upgrades snack status monotonically, and respects newer settings', async () => {
    const localVec = makeDescriptor128(10);
    const remoteVec = makeDescriptor128(20);
    const date = '2026-11-17';

    // Seed local DB
    const db = await getDb();
    const localStudent: Student = {
      id: 'local-1',
      name: 'Ana Local',
      nameNormalized: 'ana local',
      enrollment: 'ENR-01',
      enrollmentNormalized: 'enr-01',
      className: '4º A',
      shift: 'manha',
      descriptors: [localVec],
      active: true,
      createdAt: '2026-11-10T08:00:00.000Z',
      updatedAt: '2026-11-17T08:00:00.000Z',
    };
    const localStudent2: Student = {
      id: 'local-2',
      name: 'Beto Local',
      nameNormalized: 'beto local',
      enrollment: 'ENR-02',
      enrollmentNormalized: 'enr-02',
      className: '4º A',
      shift: 'manha',
      descriptors: [],
      active: true,
      createdAt: '2026-11-10T08:00:00.000Z',
      updatedAt: '2026-11-17T08:00:00.000Z',
    };

    const localAtt1: AttendanceRecord = {
      id: 'att-local-1',
      studentId: 'local-1',
      studentNameSnapshot: 'Ana Local',
      studentEnrollmentSnapshot: 'ENR-01',
      studentClassSnapshot: '4º A',
      studentShiftSnapshot: 'manha',
      date,
      shift: 'manha',
      checkedInAt: '2026-11-17T07:30:00.000Z',
      method: 'face',
      matchDistance: 0.2,
    };

    // local-1 already DELIVERED; local-2 is NOT_REQUESTED
    const localSnack1: SnackRecord = {
      id: 'snk-local-1',
      studentId: 'local-1',
      studentNameSnapshot: 'Ana Local',
      studentEnrollmentSnapshot: 'ENR-01',
      studentClassSnapshot: '4º A',
      studentShiftSnapshot: 'manha',
      date,
      shift: 'manha',
      status: 'delivered',
      requestedAt: '2026-11-17T07:30:00.000Z',
      deliveredAt: '2026-11-17T09:30:00.000Z',
      deliveryMethod: 'face',
      isExceptional: false,
      updatedAt: '2026-11-17T09:30:00.000Z',
    };
    const localSnack2: SnackRecord = {
      id: 'snk-local-2',
      studentId: 'local-2',
      studentNameSnapshot: 'Beto Local',
      studentEnrollmentSnapshot: 'ENR-02',
      studentClassSnapshot: '4º A',
      studentShiftSnapshot: 'manha',
      date,
      shift: 'manha',
      status: 'not_requested',
      isExceptional: false,
      updatedAt: '2026-11-17T07:35:00.000Z',
    };
    const localSettings: AppSettings = {
      key: 'app_settings',
      matchThreshold: 0.55,
      defaultShiftMode: 'auto',
      schoolName: 'Escola Local',
      scanCooldownMs: 3000,
      updatedAt: '2026-11-17T10:00:00.000Z',
    };

    const tx = db.transaction(
      ['students', 'attendances', 'snacks', 'settings'],
      'readwrite',
    );
    await tx.objectStore('students').put(localStudent);
    await tx.objectStore('students').put(localStudent2);
    await tx.objectStore('attendances').put(localAtt1);
    await tx.objectStore('snacks').put(localSnack1);
    await tx.objectStore('snacks').put(localSnack2);
    await tx.objectStore('settings').put(localSettings);
    await tx.done;

    // Remote backup from another tablet with remapped ID 'remote-99' for ENR-01
    const remotePayload = buildBackupPayloadV1({
      exportedAt: '2026-11-17T11:00:00.000Z',
      students: [
        {
          id: 'remote-99',
          name: 'Ana Local Atualizada',
          nameNormalized: 'ana local atualizada',
          enrollment: 'enr-01',
          enrollmentNormalized: 'enr-01',
          className: '4º A',
          shift: 'manha',
          descriptors: [localVec, remoteVec],
          active: true,
          createdAt: '2026-11-09T08:00:00.000Z',
          updatedAt: '2026-11-17T11:00:00.000Z',
        },
        {
          id: 'remote-100',
          name: 'Carla Nova',
          nameNormalized: 'carla nova',
          enrollment: 'ENR-03',
          enrollmentNormalized: 'enr-03',
          className: '5º A',
          shift: 'tarde',
          descriptors: [makeDescriptor128(30)],
          active: true,
          createdAt: '2026-11-17T08:00:00.000Z',
          updatedAt: '2026-11-17T08:00:00.000Z',
        },
      ],
      attendances: [
        // Duplicate for ENR-01 on same date/shift -> must be skipped
        {
          id: 'att-remote-dup',
          studentId: 'remote-99',
          studentNameSnapshot: 'Ana Local',
          studentEnrollmentSnapshot: 'enr-01',
          studentClassSnapshot: '4º A',
          studentShiftSnapshot: 'manha',
          date,
          shift: 'manha',
          checkedInAt: '2026-11-17T07:45:00.000Z',
          method: 'manual',
        },
        // New attendance for remote-100
        {
          id: 'att-local-1', // intentionally collides with local-1's attendance ID
          studentId: 'remote-100',
          studentNameSnapshot: 'Carla Nova',
          studentEnrollmentSnapshot: 'ENR-03',
          studentClassSnapshot: '5º A',
          studentShiftSnapshot: 'tarde',
          date,
          shift: 'tarde',
          checkedInAt: '2026-11-17T13:05:00.000Z',
          method: 'manual',
        },
      ],
      snacks: [
        // Attempt to downgrade delivered -> requested for ENR-01 -> must NOT downgrade
        {
          id: 'snk-remote-downgrade',
          studentId: 'remote-99',
          studentNameSnapshot: 'Ana Local',
          studentEnrollmentSnapshot: 'enr-01',
          studentClassSnapshot: '4º A',
          studentShiftSnapshot: 'manha',
          date,
          shift: 'manha',
          status: 'requested',
          requestedAt: '2026-11-17T07:45:00.000Z',
          isExceptional: false,
          updatedAt: '2026-11-17T07:45:00.000Z',
        },
        // Upgrade local-2 from not_requested -> exceptional
        {
          id: 'snk-remote-upgrade',
          studentId: 'local-2',
          studentNameSnapshot: 'Beto Local',
          studentEnrollmentSnapshot: 'ENR-02',
          studentClassSnapshot: '4º A',
          studentShiftSnapshot: 'manha',
          date,
          shift: 'manha',
          status: 'exceptional',
          deliveredAt: '2026-11-17T09:50:00.000Z',
          deliveryMethod: 'manual',
          isExceptional: true,
          exceptionalNote: 'Merge upgrade',
          updatedAt: '2026-11-17T09:50:00.000Z',
        },
        // New snack for remote-100
        {
          id: 'snk-remote-new',
          studentId: 'remote-100',
          studentNameSnapshot: 'Carla Nova',
          studentEnrollmentSnapshot: 'ENR-03',
          studentClassSnapshot: '5º A',
          studentShiftSnapshot: 'tarde',
          date,
          shift: 'tarde',
          status: 'requested',
          requestedAt: '2026-11-17T13:05:00.000Z',
          isExceptional: false,
          updatedAt: '2026-11-17T13:05:00.000Z',
        },
      ],
      settings: [
        {
          key: 'app_settings',
          matchThreshold: 0.45,
          defaultShiftMode: 'tarde',
          schoolName: 'Escola Antiga Ignorada',
          scanCooldownMs: 1500,
          updatedAt: '2026-11-16T10:00:00.000Z', // Older than local -> preserve local
        },
      ],
    });

    const summary = await importBackupJson(
      JSON.stringify(remotePayload),
      'merge',
    );
    expect(summary).toEqual({
      mode: 'merge',
      studentsImported: 2,
      attendancesImported: 1,
      snacksImported: 2,
      settingsUpdated: false,
    });

    const mergedAna = await schoolService.getStudentById('local-1');
    expect(mergedAna).not.toBeNull();
    expect(mergedAna?.name).toBe('Ana Local Atualizada');
    expect(mergedAna?.createdAt).toBe('2026-11-09T08:00:00.000Z');
    // Deduplicated union of [localVec] and [localVec, remoteVec] => 2 descriptors
    expect(mergedAna?.descriptors).toHaveLength(2);
    expect(await schoolService.getStudentById('remote-99')).toBeNull();

    // Kitchen dashboard verifies no duplicate attendances & proper snack statuses
    const dash = await schoolService.getKitchenDashboard(date, 'todos');
    expect(dash.counts).toEqual({
      presentCount: 2,
      requestedForecastCount: 2,
      deliveredNormalCount: 1,
      deliveredExceptionalCount: 1,
      deliveredTotalCount: 2,
      pendingCount: 1,
    });

    const anaRow = dash.rows.find((r) => r.studentId === 'local-1');
    expect(anaRow?.snackStatus).toBe('delivered');
    const betoRow = dash.rows.find((r) => r.studentId === 'local-2');
    expect(betoRow?.snackStatus).toBe('exceptional');
    expect(betoRow?.exceptionalNote).toBe('Merge upgrade');

    // Older incoming settings did not overwrite newer local settings
    const settings = await schoolService.getSettings();
    expect(settings.schoolName).toBe('Escola Local');
  });

  it('rejects corrupt/invalid JSON payloads cleanly without altering existing database state, and rolls back replace on mid-transaction failure', async () => {
    const seeded = await schoolService.createStudent({
      name: 'Aluno Preservado',
      enrollment: 'PRES-01',
      className: '1º A',
      shift: 'manha',
      descriptors: [makeDescriptor128(99)],
    });

    const validJson = await exportBackupJson('2026-11-17T12:00:00.000Z');
    const baseObj = JSON.parse(validJson) as BackupPayloadV1;

    const invalidPayloads: string[] = [
      '',
      '{not-json',
      JSON.stringify({ ...baseObj, app: 'wrong-app' }),
      JSON.stringify({ ...baseObj, schemaVersion: 2 }),
      JSON.stringify({ ...baseObj, data: { students: [] } }),
      JSON.stringify({
        ...baseObj,
        data: {
          ...baseObj.data,
          students: [
            {
              ...baseObj.data.students[0],
              descriptors: [{ '0': 0.1, '1': 0.2 }],
            },
          ],
        },
      }),
      JSON.stringify({
        ...baseObj,
        data: {
          ...baseObj.data,
          students: [
            {
              ...baseObj.data.students[0],
              descriptors: [new Array(64).fill(0.1)],
            },
          ],
        },
      }),
      JSON.stringify({
        ...baseObj,
        data: {
          ...baseObj.data,
          students: [
            {
              ...baseObj.data.students[0],
              descriptors: [[Number.NaN, ...new Array(127).fill(0)]],
            },
          ],
        },
      }),
      JSON.stringify({
        ...baseObj,
        data: {
          ...baseObj.data,
          students: [
            baseObj.data.students[0],
            { ...baseObj.data.students[0], id: 'dup-id-diff' },
          ],
        },
      }),
      JSON.stringify({
        ...baseObj,
        data: {
          ...baseObj.data,
          snacks: [
            {
              id: 'snk-invalid',
              studentId: seeded.id,
              studentNameSnapshot: seeded.name,
              studentEnrollmentSnapshot: seeded.enrollment,
              studentClassSnapshot: seeded.className,
              studentShiftSnapshot: seeded.shift,
              date: '2026-11-17',
              shift: 'manha',
              status: 'delivered',
              isExceptional: true, // inconsistent with status 'delivered'
              deliveredAt: '2026-11-17T12:00:00.000Z',
              updatedAt: '2026-11-17T12:00:00.000Z',
            },
          ],
        },
      }),
      JSON.stringify({
        ...baseObj,
        data: {
          ...baseObj.data,
          settings: [
            {
              key: 'app_settings',
              matchThreshold: 0.99,
              defaultShiftMode: 'auto',
              schoolName: 'Teste',
              scanCooldownMs: 3000,
              updatedAt: '2026-11-17T12:00:00.000Z',
            },
          ],
        },
      }),
    ];

    for (const badJson of invalidPayloads) {
      await expect(
        schoolService.importBackupJson(badJson, 'replace'),
      ).rejects.toBeInstanceOf(BackupValidationError);
      await expect(
        schoolService.importBackupJson(badJson, 'merge'),
      ).rejects.toBeInstanceOf(BackupValidationError);
    }

    // Seeded student remains untouched
    const afterInvalid = await schoolService.listStudents();
    expect(afterInvalid).toHaveLength(1);
    expect(afterInvalid[0].id).toBe(seeded.id);

    // Simulate mid-transaction IDB failure during replace -> atomic rollback preserves seeded student
    const db = await getDb();
    const originalTx = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementation(((
      storeNames: unknown,
      mode?: IDBTransactionMode,
    ) => {
      const tx = originalTx(
        storeNames as Parameters<typeof originalTx>[0],
        mode,
      );
      tx.done.catch(() => undefined);
      if (mode === 'readwrite') {
        const origObjectStore = tx.objectStore.bind(tx);
        vi.spyOn(tx, 'objectStore').mockImplementation(((name: unknown) => {
          const store = origObjectStore(
            name as Parameters<typeof origObjectStore>[0],
          );
          if (name === 'settings') {
            const writeStore = store as unknown as IDBPObjectStore<
              EscolaDBSchema,
              ('students' | 'attendances' | 'snacks' | 'settings')[],
              'settings',
              'readwrite'
            >;
            vi.spyOn(writeStore, 'add').mockRejectedValueOnce(
              new Error('Simulated mid-transaction failure'),
            );
          }
          return store;
        }) as typeof tx.objectStore);
      }
      return tx;
    }) as typeof db.transaction);

    const validWithSettings = JSON.stringify({
      ...baseObj,
      data: {
        ...baseObj.data,
        students: [
          {
            ...baseObj.data.students[0],
            id: 'new-student-should-rollback',
            enrollment: 'NEW-999',
            enrollmentNormalized: 'new-999',
          },
        ],
        settings: [
          {
            key: 'app_settings',
            matchThreshold: 0.55,
            defaultShiftMode: 'auto',
            schoolName: 'Should Rollback',
            scanCooldownMs: 3000,
            updatedAt: '2026-11-17T12:00:00.000Z',
          },
        ],
      },
    });

    await expect(
      importBackupJson(validWithSettings, 'replace'),
    ).rejects.toThrow('Simulated mid-transaction failure');

    vi.restoreAllMocks();

    const afterRollback = await schoolService.listStudents();
    expect(afterRollback).toHaveLength(1);
    expect(afterRollback[0].id).toBe(seeded.id);
  });
});
