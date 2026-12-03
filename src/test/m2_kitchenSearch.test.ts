import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { filterKitchenRosterRows } from '../domain/kitchenSummary';
import { closeDb, resetDbForTests } from '../storage/db';
import { schoolService } from '../services/schoolService';

function makeDescriptor128(seed: number): number[] {
  return Array.from({ length: 128 }, (_, i) =>
    Number((Math.cos(seed * 7 + i * 0.19) * 0.2).toFixed(6)),
  );
}

describe('M2 AC (c) Kitchen Forecast Invariants & AC (f) Manual Search', () => {
  beforeEach(async () => {
    await resetDbForTests();
  });

  afterEach(async () => {
    await closeDb();
  });

  it('AC (c): maintains Kitchen math invariants across check-ins, updates, normal deliveries, exceptional releases, and shift filters', async () => {
    const s1 = await schoolService.createStudent({
      name: 'Alice Manhã',
      enrollment: 'M-001',
      className: '1º A',
      shift: 'manha',
    });
    const s2 = await schoolService.createStudent({
      name: 'Bruno Manhã',
      enrollment: 'M-002',
      className: '1º A',
      shift: 'manha',
    });
    const s3 = await schoolService.createStudent({
      name: 'Carla Tarde',
      enrollment: 'T-001',
      className: '2º B',
      shift: 'tarde',
    });
    const s4 = await schoolService.createStudent({
      name: 'Daniel Integral',
      enrollment: 'I-001',
      className: '3º C',
      shift: 'integral',
    });

    const date = '2026-11-17';
    const otherDate = '2026-11-18';

    // Step 1: Check-ins across shifts
    await schoolService.registerPortariaEntry({
      studentId: s1.id,
      date,
      operationMode: 'auto',
      wantsSnack: true,
      method: 'face',
      matchDistance: 0.3,
    });
    await schoolService.registerPortariaEntry({
      studentId: s2.id,
      date,
      operationMode: 'auto',
      wantsSnack: false,
      method: 'manual',
    });
    await schoolService.registerPortariaEntry({
      studentId: s3.id,
      date,
      operationMode: 'auto',
      wantsSnack: true,
      method: 'manual',
    });
    // Integral student checks in for manha and tarde separately
    await schoolService.registerPortariaEntry({
      studentId: s4.id,
      date,
      operationMode: 'manha',
      wantsSnack: true,
      method: 'manual',
    });
    await schoolService.registerPortariaEntry({
      studentId: s4.id,
      date,
      operationMode: 'tarde',
      wantsSnack: false,
      method: 'manual',
    });
    // Another date record that must not bleed into `date`
    await schoolService.registerPortariaEntry({
      studentId: s1.id,
      date: otherDate,
      operationMode: 'auto',
      wantsSnack: true,
      method: 'manual',
    });

    let dash = await schoolService.getKitchenDashboard(date, 'todos');
    expect(dash.counts).toEqual({
      presentCount: 5,
      requestedForecastCount: 3,
      deliveredNormalCount: 0,
      deliveredExceptionalCount: 0,
      deliveredTotalCount: 0,
      pendingCount: 3,
    });

    // Step 2: Portaria intent update on s2 (false -> true)
    await schoolService.registerPortariaEntry({
      studentId: s2.id,
      date,
      operationMode: 'auto',
      wantsSnack: true,
      method: 'manual',
      allowSnackUpdate: true,
    });

    dash = await schoolService.getKitchenDashboard(date, 'todos');
    expect(dash.counts.requestedForecastCount).toBe(4);
    expect(dash.counts.pendingCount).toBe(4);

    // Step 3: Deliver s1 normal snack
    await schoolService.confirmSnackPickup({
      studentId: s1.id,
      date,
      operationMode: 'auto',
      method: 'face',
    });

    dash = await schoolService.getKitchenDashboard(date, 'todos');
    expect(dash.counts).toEqual({
      presentCount: 5,
      requestedForecastCount: 4,
      deliveredNormalCount: 1,
      deliveredExceptionalCount: 0,
      deliveredTotalCount: 1,
      pendingCount: 3,
    });
    expect(dash.counts.requestedForecastCount).toBe(
      dash.counts.pendingCount + dash.counts.deliveredNormalCount,
    );

    // Step 4: Exceptional release for s4 afternoon (was not_requested) AND s3 without Portaria entry?
    // Let's release s4 tarde (present, not_requested -> exceptional) and create s5 without Portaria check-in
    await schoolService.releaseExceptionalSnack({
      studentId: s4.id,
      date,
      operationMode: 'tarde',
      method: 'manual',
      note: 'Autorizado pela coordenação',
    });

    const s5 = await schoolService.createStudent({
      name: 'Eduarda Sem Entrada',
      enrollment: 'T-099',
      className: '2º B',
      shift: 'tarde',
    });
    await schoolService.releaseExceptionalSnack({
      studentId: s5.id,
      date,
      operationMode: 'auto',
      method: 'manual',
      note: 'Sem entrada na portaria',
    });

    dash = await schoolService.getKitchenDashboard(date, 'todos');
    expect(dash.counts).toEqual({
      presentCount: 5,
      requestedForecastCount: 4,
      deliveredNormalCount: 1,
      deliveredExceptionalCount: 2,
      deliveredTotalCount: 3,
      pendingCount: 3,
    });
    // Core math invariants
    expect(dash.counts.requestedForecastCount).toBe(
      dash.counts.pendingCount + dash.counts.deliveredNormalCount,
    );
    expect(dash.counts.deliveredTotalCount).toBe(
      dash.counts.deliveredNormalCount + dash.counts.deliveredExceptionalCount,
    );
    expect(dash.counts.pendingCount).toBeGreaterThanOrEqual(0);

    // Verify shift filters
    const manhaDash = await schoolService.getKitchenDashboard(date, 'manha');
    expect(manhaDash.counts).toEqual({
      presentCount: 3,
      requestedForecastCount: 3,
      deliveredNormalCount: 1,
      deliveredExceptionalCount: 0,
      deliveredTotalCount: 1,
      pendingCount: 2,
    });

    const tardeDash = await schoolService.getKitchenDashboard(date, 'tarde');
    expect(tardeDash.counts).toEqual({
      presentCount: 2,
      requestedForecastCount: 1,
      deliveredNormalCount: 0,
      deliveredExceptionalCount: 2,
      deliveredTotalCount: 2,
      pendingCount: 1,
    });

    // Verify row with present: false (exceptional without Portaria) & roster filtering
    const absentExceptionalRow = tardeDash.rows.find(
      (r) => r.studentId === s5.id,
    );
    expect(absentExceptionalRow).toBeDefined();
    expect(absentExceptionalRow?.present).toBe(false);
    expect(absentExceptionalRow?.snackStatus).toBe('exceptional');
    expect(absentExceptionalRow?.exceptionalNote).toBe('Sem entrada na portaria');

    const exceptionalRows = filterKitchenRosterRows(dash.rows, {
      snackStatus: 'exceptional',
      query: 'eduarda',
    });
    expect(exceptionalRows).toHaveLength(1);
    expect(exceptionalRows[0].studentId).toBe(s5.id);
  });

  it('AC (f): searches students accent-insensitively by name, multi-token, or matrícula and filters roster accurately', async () => {
    const jose = await schoolService.createStudent({
      name: 'José Antônio da Silva',
      enrollment: '2026-MAT-001',
      className: '5º A',
      shift: 'manha',
      descriptors: [makeDescriptor128(1)],
    });
    const maria = await schoolService.createStudent({
      name: 'María Eduarda Gonçalves',
      enrollment: '2026-MAT-002',
      className: '5º B',
      shift: 'tarde',
    });
    const joao = await schoolService.createStudent({
      name: 'João Pedro Conceição',
      enrollment: '2026-MAT-003',
      className: '6º A',
      shift: 'integral',
      descriptors: [makeDescriptor128(2)],
    });
    const inactive = await schoolService.createStudent({
      name: 'José Inativo',
      enrollment: '2026-MAT-999',
      className: '5º A',
      shift: 'manha',
      active: false,
    });

    // Accent-insensitive & zero-width char resilience
    const byUnaccented = await schoolService.searchStudents('jose\u200B');
    expect(byUnaccented.map((s) => s.id)).toEqual([jose.id]);

    // Multi-token name search ("joao conceicao" matches "João Pedro Conceição")
    const byMultiToken = await schoolService.searchStudents('joao conceicao');
    expect(byMultiToken.map((s) => s.id)).toEqual([joao.id]);

    // Case-insensitive partial matrícula search
    const byEnrollment = await schoolService.searchStudents('  mat-002 ');
    expect(byEnrollment.map((s) => s.id)).toEqual([maria.id]);

    // ActiveOnly false includes inactive student
    const withInactive = await schoolService.searchStudents('jose', {
      activeOnly: false,
    });
    expect(withInactive.map((s) => s.id)).toEqual([jose.id, inactive.id]);

    // Shift filter & limit
    const limited = await schoolService.searchStudents('2026-mat', {
      limit: 2,
    });
    expect(limited).toHaveLength(2);

    const tardeOnly = await schoolService.searchStudents('', {
      shift: 'tarde',
    });
    expect(tardeOnly.map((s) => s.id)).toEqual([maria.id]);

    // listStudents filter combinations (hasBiometrics, className, active)
    const withBio = await schoolService.listStudents({ hasBiometrics: true });
    expect(withBio.map((s) => s.id)).toEqual([joao.id, jose.id]);

    const class5A = await schoolService.listStudents({
      className: '5º a',
      active: true,
    });
    expect(class5A.map((s) => s.id)).toEqual([jose.id]);
  });
});
