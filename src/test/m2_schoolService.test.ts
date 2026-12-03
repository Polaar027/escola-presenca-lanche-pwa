import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SchoolDomainError } from '../domain/attendanceRules';
import { getLocalDateString } from '../domain/dateShift';
import {
  closeDb,
  DB_NAME,
  getDb,
  resetDbForTests,
} from '../storage/db';
import {
  createSyncChannel,
  SYNC_CHANNEL_NAME,
  type BroadcastChannelLike,
} from '../storage/syncChannel';
import { createSchoolService, schoolService } from '../services/schoolService';

function makeDescriptor128(seed: number): number[] {
  return Array.from({ length: 128 }, (_, i) =>
    Number((Math.sin(seed * 13 + i * 0.37) * 0.25).toFixed(6)),
  );
}

describe('M2 schoolService & IndexedDB persistence', () => {
  beforeEach(async () => {
    await resetDbForTests();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await closeDb();
  });

  it('creates IndexedDB schema v1 stores/indexes (omitting boolean by_active) and enforces transaction rollback on abort', async () => {
    const db = await getDb();
    expect(db.name).toBe(DB_NAME);
    expect(db.version).toBe(1);
    expect(Array.from(db.objectStoreNames).sort()).toEqual([
      'attendances',
      'settings',
      'snacks',
      'students',
    ]);

    const tx = db.transaction(
      ['students', 'attendances', 'snacks'],
      'readwrite',
    );
    expect(Array.from(tx.objectStore('students').indexNames).sort()).toEqual([
      'by_enrollmentNormalized',
      'by_shift',
    ]);
    expect(Array.from(tx.objectStore('attendances').indexNames).sort()).toEqual([
      'by_date',
      'by_date_shift',
      'by_unique_entry',
    ]);
    expect(Array.from(tx.objectStore('snacks').indexNames).sort()).toEqual([
      'by_date',
      'by_date_shift',
      'by_status',
      'by_unique_snack',
    ]);

    const now = new Date().toISOString();
    await tx.objectStore('students').put({
      id: 'rollback-stu-1',
      name: 'Aluno Rollback',
      nameNormalized: 'aluno rollback',
      enrollment: 'RB-001',
      enrollmentNormalized: 'rb-001',
      className: '1º A',
      shift: 'manha',
      descriptors: [makeDescriptor128(1)],
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    tx.abort();
    await expect(tx.done).rejects.toThrow();

    const students = await schoolService.listStudents();
    expect(students).toHaveLength(0);
  });

  it('validates Student CRUD, unique normalized enrollment, 128-d descriptors, and preserves historical snapshots on delete', async () => {
    const manhaStudent = await schoolService.createStudent({
      name: '  Ana   Clara  ',
      enrollment: '  2026-A-01 ',
      className: ' 5º A ',
      shift: 'manha',
      descriptors: [makeDescriptor128(1), makeDescriptor128(2)],
      photoDataUrl: 'data:image/jpeg;base64,ZmFrZQ==',
    });

    expect(manhaStudent.name).toBe('Ana   Clara');
    expect(manhaStudent.nameNormalized).toBe('ana clara');
    expect(manhaStudent.enrollmentNormalized).toBe('2026-a-01');
    expect(manhaStudent.className).toBe('5º A');
    expect(manhaStudent.descriptors).toHaveLength(2);
    expect(manhaStudent.descriptors[0]).toHaveLength(128);
    expect(manhaStudent.active).toBe(true);

    const noBioStudent = await schoolService.createStudent({
      name: 'Bruno Dias',
      enrollment: '2026-B-02',
      className: '6º B',
      shift: 'tarde',
    });
    expect(noBioStudent.descriptors).toEqual([]);
    expect('photoDataUrl' in noBioStudent).toBe(false);

    // Duplicate enrollmentNormalized (different casing/whitespace)
    await expect(
      schoolService.createStudent({
        name: 'Outro Aluno',
        enrollment: '2026-a-01',
        className: '5º A',
        shift: 'manha',
      }),
    ).rejects.toMatchObject({ code: 'DUPLICATE_ENROLLMENT' });

    // Empty name / empty enrollment / bad descriptor
    await expect(
      schoolService.createStudent({
        name: '   ',
        enrollment: '2026-C-03',
        className: '1º A',
        shift: 'manha',
      }),
    ).rejects.toBeInstanceOf(SchoolDomainError);

    await expect(
      schoolService.createStudent({
        name: 'Carlos',
        enrollment: '2026-C-03',
        className: '1º A',
        shift: 'manha',
        descriptors: [[Number.NaN, ...new Array(127).fill(0)]],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      schoolService.createStudent({
        name: 'Carlos',
        enrollment: '2026-C-03',
        className: '1º A',
        shift: 'manha',
        descriptors: [new Array(64).fill(0.1)],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    // Update student & enrollment collision check
    const updated = await schoolService.updateStudent(manhaStudent.id, {
      name: 'Ana Clara Silva',
      shift: 'integral',
    });
    expect(updated.nameNormalized).toBe('ana clara silva');
    expect(updated.shift).toBe('integral');

    await expect(
      schoolService.updateStudent(noBioStudent.id, {
        enrollment: '2026-a-01',
      }),
    ).rejects.toMatchObject({ code: 'DUPLICATE_ENROLLMENT' });

    await expect(
      schoolService.updateStudent('non-existent-id', { name: 'Teste' }),
    ).rejects.toMatchObject({ code: 'STUDENT_NOT_FOUND' });

    // Record attendance & snack before deleting student
    const today = getLocalDateString(new Date(2026, 10, 17, 23, 30, 0));
    await schoolService.registerPortariaEntry({
      studentId: manhaStudent.id,
      date: today,
      operationMode: 'auto',
      wantsSnack: true,
      method: 'face',
      matchDistance: 0.31,
    });

    await schoolService.deleteStudent(manhaStudent.id);
    expect(await schoolService.getStudentById(manhaStudent.id)).toBeNull();

    // Historical kitchen snapshot remains intact
    const dashboard = await schoolService.getKitchenDashboard(today, 'todos');
    expect(dashboard.counts.presentCount).toBe(1);
    expect(dashboard.counts.requestedForecastCount).toBe(1);
    expect(dashboard.rows[0].studentName).toBe('Ana Clara Silva');
  });

  it('AC (b): enforces unique attendance per (studentId, date, shift), safe snack intent update, and inactive rejection', async () => {
    const student = await schoolService.createStudent({
      name: 'Mariana Costa',
      enrollment: 'MC-101',
      className: '3º A',
      shift: 'manha',
      descriptors: [makeDescriptor128(10)],
    });

    const date1 = '2026-11-17';
    const date2 = '2026-11-18';

    const first = await schoolService.registerPortariaEntry({
      studentId: student.id,
      date: date1,
      operationMode: 'auto',
      wantsSnack: false,
      method: 'face',
      matchDistance: 0.25,
    });
    expect(first.outcome).toBe('checked_in');
    expect(first.effectiveShift).toBe('manha');
    expect(first.snack.status).toBe('not_requested');
    expect(first.attendance.matchDistance).toBe(0.25);

    // Repeat check-in without allowSnackUpdate keeps attendance unique & snack unchanged
    const repeat = await schoolService.registerPortariaEntry({
      studentId: student.id,
      date: date1,
      operationMode: 'manha',
      wantsSnack: true,
      method: 'manual',
    });
    expect(repeat.outcome).toBe('already_checked_in');
    expect(repeat.attendance.id).toBe(first.attendance.id);
    expect(repeat.snack.status).toBe('not_requested');

    // Repeat check-in with allowSnackUpdate: true updates snack intent cleanly
    const updatedIntent = await schoolService.registerPortariaEntry({
      studentId: student.id,
      date: date1,
      operationMode: 'auto',
      wantsSnack: true,
      method: 'manual',
      allowSnackUpdate: true,
    });
    expect(updatedIntent.outcome).toBe('already_checked_in_snack_updated');
    expect(updatedIntent.snack.status).toBe('requested');

    // Deliver snack, then re-scan at Portaria -> already_checked_in_snack_delivered
    await schoolService.confirmSnackPickup({
      studentId: student.id,
      date: date1,
      operationMode: 'auto',
      method: 'face',
    });

    const afterDelivery = await schoolService.registerPortariaEntry({
      studentId: student.id,
      date: date1,
      operationMode: 'auto',
      wantsSnack: false,
      method: 'face',
      allowSnackUpdate: true,
    });
    expect(afterDelivery.outcome).toBe('already_checked_in_snack_delivered');
    expect(afterDelivery.alreadyDeliveredSnack).toBe(true);
    expect(afterDelivery.snack.status).toBe('delivered');

    // Different date creates a separate attendance & snack record
    const nextDay = await schoolService.registerPortariaEntry({
      studentId: student.id,
      date: date2,
      operationMode: 'auto',
      wantsSnack: true,
      method: 'manual',
    });
    expect(nextDay.outcome).toBe('checked_in');
    expect(nextDay.attendance.id).not.toBe(first.attendance.id);

    // Inactive student cannot check in or pick up snacks
    await schoolService.updateStudent(student.id, { active: false });
    await expect(
      schoolService.registerPortariaEntry({
        studentId: student.id,
        date: '2026-11-19',
        operationMode: 'auto',
        wantsSnack: true,
        method: 'manual',
      }),
    ).rejects.toMatchObject({ code: 'STUDENT_INACTIVE' });
  });

  it('supports integral multi-shift entries without warnings and cross-shift warnings for single-shift mismatches', async () => {
    const integralStudent = await schoolService.createStudent({
      name: 'Lucas Integral',
      enrollment: 'INT-01',
      className: '4º C',
      shift: 'integral',
    });
    const manhaStudent = await schoolService.createStudent({
      name: 'Pedro Manhã',
      enrollment: 'MAN-01',
      className: '4º A',
      shift: 'manha',
    });

    const date = '2026-11-17';

    const morningEntry = await schoolService.registerPortariaEntry({
      studentId: integralStudent.id,
      date,
      operationMode: 'manha',
      wantsSnack: true,
      method: 'manual',
    });
    expect(morningEntry.effectiveShift).toBe('manha');
    expect(morningEntry.crossShiftWarning).toBeUndefined();

    const afternoonEntry = await schoolService.registerPortariaEntry({
      studentId: integralStudent.id,
      date,
      operationMode: 'tarde',
      wantsSnack: true,
      method: 'manual',
    });
    expect(afternoonEntry.effectiveShift).toBe('tarde');
    expect(afternoonEntry.crossShiftWarning).toBeUndefined();
    expect(afternoonEntry.attendance.id).not.toBe(morningEntry.attendance.id);

    // Cross-shift mismatch surfaces pt-BR warning and resolves to operationMode
    const mismatchEntry = await schoolService.registerPortariaEntry({
      studentId: manhaStudent.id,
      date,
      operationMode: 'tarde',
      wantsSnack: true,
      method: 'manual',
    });
    expect(mismatchEntry.effectiveShift).toBe('tarde');
    expect(mismatchEntry.crossShiftWarning).toContain('Manhã');
    expect(mismatchEntry.crossShiftWarning).toContain('Tarde');
  });

  it('AC (d) & AC (e): blocks duplicate snack pickups, enforces exceptional release workflow, and supports integral fallback', async () => {
    const studentReq = await schoolService.createStudent({
      name: 'Sofia Alves',
      enrollment: 'SA-01',
      className: '2º A',
      shift: 'manha',
    });
    const studentNoReq = await schoolService.createStudent({
      name: 'Rafael Nunes',
      enrollment: 'RN-02',
      className: '2º B',
      shift: 'tarde',
    });
    const studentIntegral = await schoolService.createStudent({
      name: 'Beatriz Integral',
      enrollment: 'BI-03',
      className: '2º C',
      shift: 'integral',
    });

    const date = '2026-11-17';

    // Normal requested -> delivered -> blocked on 2nd attempt (both normal and exceptional)
    await schoolService.registerPortariaEntry({
      studentId: studentReq.id,
      date,
      operationMode: 'auto',
      wantsSnack: true,
      method: 'face',
      matchDistance: 0.2,
    });

    const lookupBefore = await schoolService.getSnackStatusForPickup(
      studentReq.id,
      date,
      'auto',
    );
    expect(lookupBefore.canDeliverNormal).toBe(true);
    expect(lookupBefore.needsExceptionalRelease).toBe(false);
    expect(lookupBefore.isBlockedAlreadyDelivered).toBe(false);

    // Calling exceptional release on an already-requested snack is rejected
    await expect(
      schoolService.releaseExceptionalSnack({
        studentId: studentReq.id,
        date,
        operationMode: 'auto',
        method: 'manual',
      }),
    ).rejects.toMatchObject({ code: 'SNACK_ALREADY_REQUESTED' });

    const delivered = await schoolService.confirmSnackPickup({
      studentId: studentReq.id,
      date,
      operationMode: 'auto',
      method: 'face',
    });
    expect(delivered.outcome).toBe('delivered');
    expect(delivered.deliveredAt).toBeDefined();
    expect(delivered.isExceptional).toBe(false);

    const dupNormal = await schoolService.confirmSnackPickup({
      studentId: studentReq.id,
      date,
      operationMode: 'auto',
      method: 'manual',
    });
    expect(dupNormal.outcome).toBe('blocked_already_delivered');
    expect(dupNormal.deliveredAt).toBe(delivered.deliveredAt);

    const dupExceptional = await schoolService.releaseExceptionalSnack({
      studentId: studentReq.id,
      date,
      operationMode: 'auto',
      method: 'manual',
      note: 'Tentativa duplicada',
    });
    expect(dupExceptional.outcome).toBe('blocked_already_delivered');
    expect(dupExceptional.deliveredAt).toBe(delivered.deliveredAt);

    // Student with wantsSnack: false -> needs_exceptional_release -> exceptional_released -> blocked
    await schoolService.registerPortariaEntry({
      studentId: studentNoReq.id,
      date,
      operationMode: 'auto',
      wantsSnack: false,
      method: 'manual',
    });

    const needsRelease = await schoolService.confirmSnackPickup({
      studentId: studentNoReq.id,
      date,
      operationMode: 'auto',
      method: 'manual',
    });
    expect(needsRelease.outcome).toBe('needs_exceptional_release');

    const released = await schoolService.releaseExceptionalSnack({
      studentId: studentNoReq.id,
      date,
      operationMode: 'auto',
      method: 'manual',
      note: 'Esqueceu de marcar na entrada',
    });
    expect(released.outcome).toBe('exceptional_released');
    expect(released.isExceptional).toBe(true);
    expect(released.snack?.exceptionalNote).toBe('Esqueceu de marcar na entrada');

    const blockedAfterExcep = await schoolService.confirmSnackPickup({
      studentId: studentNoReq.id,
      date,
      operationMode: 'auto',
      method: 'manual',
    });
    expect(blockedAfterExcep.outcome).toBe('blocked_already_delivered');
    expect(blockedAfterExcep.isExceptional).toBe(true);

    // Integral smart fallback: checked in under 'auto' (stored as 'integral'), picked up under 'manha'
    await schoolService.registerPortariaEntry({
      studentId: studentIntegral.id,
      date,
      operationMode: 'auto',
      wantsSnack: true,
      method: 'manual',
    });

    const fallbackLookup = await schoolService.getSnackStatusForPickup(
      studentIntegral.id,
      date,
      'manha',
    );
    expect(fallbackLookup.resolvedFromIntegralFallback).toBe(true);
    expect(fallbackLookup.effectiveShift).toBe('integral');
    expect(fallbackLookup.canDeliverNormal).toBe(true);
    expect(fallbackLookup.crossShiftWarning).toBeUndefined();

    const fallbackDelivery = await schoolService.confirmSnackPickup({
      studentId: studentIntegral.id,
      date,
      operationMode: 'manha',
      method: 'manual',
    });
    expect(fallbackDelivery.outcome).toBe('delivered');
    expect(fallbackDelivery.resolvedFromIntegralFallback).toBe(true);
    expect(fallbackDelivery.effectiveShift).toBe('integral');

    const blockedFallbackRepeat = await schoolService.confirmSnackPickup({
      studentId: studentIntegral.id,
      date,
      operationMode: 'tarde',
      method: 'manual',
    });
    expect(blockedFallbackRepeat.outcome).toBe('blocked_already_delivered');
    expect(blockedFallbackRepeat.resolvedFromIntegralFallback).toBe(true);
  });

  it('preserves terminal exceptional snack if Portaria check-in occurs after exceptional release', async () => {
    const student = await schoolService.createStudent({
      name: 'Gabriel Tarde',
      enrollment: 'GT-55',
      className: '7º A',
      shift: 'tarde',
    });
    const date = '2026-11-17';

    const exc = await schoolService.releaseExceptionalSnack({
      studentId: student.id,
      date,
      operationMode: 'auto',
      method: 'manual',
      note: 'Chegou direto ao refeitório',
    });
    expect(exc.outcome).toBe('exceptional_released');

    const entry = await schoolService.registerPortariaEntry({
      studentId: student.id,
      date,
      operationMode: 'auto',
      wantsSnack: true,
      method: 'manual',
    });
    expect(entry.outcome).toBe('checked_in');
    expect(entry.alreadyDeliveredSnack).toBe(true);
    expect(entry.snack.status).toBe('exceptional');
    expect(entry.snack.isExceptional).toBe(true);
  });

  it('persists students (with 128-d vectors), attendances, snacks, and settings across IndexedDB close and reopen', async () => {
    const vec = makeDescriptor128(42);
    const student = await schoolService.createStudent({
      name: 'Helena Rocha',
      enrollment: 'HR-99',
      className: '9º A',
      shift: 'manha',
      descriptors: [vec],
    });

    await schoolService.updateSettings({
      schoolName: 'EMEF Paulo Freire',
      matchThreshold: 0.48,
      scanCooldownMs: 2500,
      defaultShiftMode: 'manha',
    });

    const date = '2026-11-17';
    await schoolService.registerPortariaEntry({
      studentId: student.id,
      date,
      operationMode: 'auto',
      wantsSnack: true,
      method: 'face',
      matchDistance: 0.22,
    });

    // Close DB handle without deleting database
    await closeDb();

    const reloadedStudent = await schoolService.getStudentById(student.id);
    expect(reloadedStudent).not.toBeNull();
    expect(reloadedStudent?.descriptors[0]).toEqual(vec);

    const reloadedSettings = await schoolService.getSettings();
    expect(reloadedSettings.schoolName).toBe('EMEF Paulo Freire');
    expect(reloadedSettings.matchThreshold).toBe(0.48);

    const dashboard = await schoolService.getKitchenDashboard(date, 'manha');
    expect(dashboard.counts.presentCount).toBe(1);
    expect(dashboard.counts.pendingCount).toBe(1);
  });

  it('supports cross-tab BroadcastChannel sync, self-echo suppression, and graceful fallback when BroadcastChannel is unavailable', async () => {
    const channelBus = new Map<string, Set<MockChannel>>();

    class MockChannel implements BroadcastChannelLike {
      readonly name: string;
      onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
      private closed = false;

      constructor(name: string) {
        this.name = name;
        const peers = channelBus.get(name) ?? new Set<MockChannel>();
        peers.add(this);
        channelBus.set(name, peers);
      }

      postMessage(message: unknown): void {
        if (this.closed) return;
        const peers = channelBus.get(this.name) ?? new Set<MockChannel>();
        for (const peer of peers) {
          if (peer !== this && !peer.closed && peer.onmessage) {
            peer.onmessage({ data: message } as MessageEvent<unknown>);
          }
        }
      }

      close(): void {
        this.closed = true;
        this.onmessage = null;
        channelBus.get(this.name)?.delete(this);
      }
    }

    const syncTabA = createSyncChannel({
      BroadcastChannelCtor: MockChannel,
      sourceId: 'tab-a',
    });
    const syncTabB = createSyncChannel({
      BroadcastChannelCtor: MockChannel,
      sourceId: 'tab-b',
    });

    expect(syncTabA.isSupported()).toBe(true);
    expect(syncTabB.isSupported()).toBe(true);

    const serviceA = createSchoolService({ sync: syncTabA });
    const serviceB = createSchoolService({ sync: syncTabB });

    const tabAListener = vi.fn();
    const tabBListener = vi.fn();
    const unsubA = serviceA.subscribe?.(tabAListener);
    const unsubB = serviceB.subscribe?.(tabBListener);

    await serviceA.createStudent({
      name: 'Aluno Sync',
      enrollment: 'SYNC-1',
      className: '1º A',
      shift: 'manha',
    });

    // Tab A fires once from its own local mutation (self-echo over BroadcastChannel ignored)
    expect(tabAListener).toHaveBeenCalledTimes(1);
    // Tab B receives remote BroadcastChannel notification
    expect(tabBListener).toHaveBeenCalledTimes(1);

    // Self-echo check at channel level
    const rawSyncSelf = vi.fn();
    syncTabA.subscribe(rawSyncSelf);
    syncTabA.emit('students');
    expect(rawSyncSelf).not.toHaveBeenCalled();

    unsubA?.();
    unsubB?.();
    syncTabA.close();
    syncTabB.close();

    // Unavailable BroadcastChannel fallback (null ctor and undefined global)
    vi.stubGlobal('BroadcastChannel', undefined);
    const fallbackSync = createSyncChannel();
    expect(fallbackSync.isSupported()).toBe(false);
    expect(() => fallbackSync.emit('all')).not.toThrow();

    const fallbackService = createSchoolService({
      sync: createSyncChannel({ BroadcastChannelCtor: null }),
    });
    const fallbackListener = vi.fn();
    const unsubFallback = fallbackService.subscribe?.(fallbackListener);
    await fallbackService.updateSettings({ schoolName: 'Escola Offline' });
    expect(fallbackListener).toHaveBeenCalledTimes(1);
    unsubFallback?.();
    fallbackSync.close();

    expect(SYNC_CHANNEL_NAME).toBe('escola-presenca-lanche-sync');
  });

  it('validates settings patch ranges cleanly', async () => {
    await expect(
      schoolService.updateSettings({ matchThreshold: 0.2 }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      schoolService.updateSettings({ matchThreshold: 0.9 }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      schoolService.updateSettings({ scanCooldownMs: -1 }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      schoolService.updateSettings({ schoolName: '   ' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
