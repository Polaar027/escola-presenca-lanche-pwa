import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  makeBackupPayloadV1,
  makeSyntheticStudent,
  type AttendanceRecord,
  type BackupPayloadOverrides,
  type Shift,
  type SnackRecord,
  type SnackStatus,
  type Student,
} from '../fixtures/backup-fixtures';
import {
  importBackupViaUi,
  readIndexedDbSnapshot,
} from '../helpers/idb-backup';
import {
  VIEWPORTS,
  assertNoHorizontalOverflow,
} from '../helpers/mobile-ergonomics';
import { attachExternalNetworkAudit } from '../helpers/network-audit';
import {
  goOfflineAndReload,
  launchOfflineReadyContext,
} from '../helpers/pwa-offline';
import {
  ROUTES,
  TEST_IDS,
  assertStatusBannerContains,
  navigateOpenRoute,
  searchAndSelectStudent,
} from '../helpers/school-ui';

function localDateString(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function addLocalDays(date: Date, deltaDays: number): Date {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + deltaDays,
  );
}

function parseFirstInt(rawText: string): number {
  const match = rawText.match(/\d+/);
  if (!match) {
    throw new Error(`Expected integer in KPI text, got "${rawText}"`);
  }
  return Number.parseInt(match[0], 10);
}

async function expectKpi(
  page: Page,
  testId: string,
  expected: number,
): Promise<void> {
  await expect
    .poll(async () => {
      const text = await page.getByTestId(testId).innerText();
      return parseFirstInt(text);
    })
    .toBe(expected);
}

async function readIdbStores(page: Page): Promise<{
  students: Student[];
  attendances: AttendanceRecord[];
  snacks: SnackRecord[];
}> {
  const snapshot = await readIndexedDbSnapshot(page);
  return {
    students: (snapshot.stores.students ?? []) as Student[],
    attendances: (snapshot.stores.attendances ?? []) as AttendanceRecord[],
    snacks: (snapshot.stores.snacks ?? []) as SnackRecord[],
  };
}

async function seedViaImport(
  page: Page,
  overrides: BackupPayloadOverrides,
): Promise<void> {
  await importBackupViaUi(page, makeBackupPayloadV1(overrides), 'replace');
  const expectedStudents = overrides.data?.students?.length ?? 0;
  if (expectedStudents > 0) {
    await expect
      .poll(async () => (await readIdbStores(page)).students.length)
      .toBe(expectedStudents);
  }
}

function makeAttendanceRecord(
  student: Student,
  overrides: Partial<AttendanceRecord> = {},
): AttendanceRecord {
  const date = overrides.date ?? localDateString();
  const shift: Shift = overrides.shift ?? student.shift;
  return {
    id: overrides.id ?? `att-${student.id}-${date}-${shift}`,
    studentId: student.id,
    studentNameSnapshot: student.name,
    studentEnrollmentSnapshot: student.enrollment,
    studentClassSnapshot: student.className,
    studentShiftSnapshot: student.shift,
    date,
    shift,
    checkedInAt: overrides.checkedInAt ?? '2026-11-17T10:30:00.000Z',
    method: overrides.method ?? 'manual',
    ...(overrides.matchDistance !== undefined
      ? { matchDistance: overrides.matchDistance }
      : {}),
  };
}

function makeSnackRecord(
  student: Student,
  status: SnackStatus,
  overrides: Partial<SnackRecord> = {},
): SnackRecord {
  const date = overrides.date ?? localDateString();
  const shift: Shift = overrides.shift ?? student.shift;
  const nowIso = '2026-11-17T10:30:00.000Z';
  return {
    id: overrides.id ?? `snk-${student.id}-${date}-${shift}`,
    studentId: student.id,
    studentNameSnapshot: student.name,
    studentEnrollmentSnapshot: student.enrollment,
    studentClassSnapshot: student.className,
    studentShiftSnapshot: student.shift,
    date,
    shift,
    status,
    ...(status === 'requested' || status === 'delivered'
      ? { requestedAt: overrides.requestedAt ?? nowIso }
      : {}),
    ...(status === 'delivered' || status === 'exceptional'
      ? {
          deliveredAt: overrides.deliveredAt ?? '2026-11-17T13:15:00.000Z',
          deliveryMethod: overrides.deliveryMethod ?? 'manual',
        }
      : {}),
    isExceptional: overrides.isExceptional ?? status === 'exceptional',
    ...(overrides.exceptionalNote !== undefined
      ? { exceptionalNote: overrides.exceptionalNote }
      : {}),
    updatedAt: overrides.updatedAt ?? nowIso,
  };
}

function findAlunoRow(page: Page, uniqueText: string): Locator {
  const list = page.getByTestId(TEST_IDS.ALUNOS_LIST);
  return list
    .getByText(uniqueText, { exact: false })
    .first()
    .locator('xpath=ancestor::*[self::li or self::tr or self::article or .//button][1]');
}

async function deactivateAlunoViaRow(
  page: Page,
  enrollment: string,
): Promise<void> {
  const row = findAlunoRow(page, enrollment);
  await expect(row).toBeVisible();
  const pattern = /desativar|inativar|desabilitar/i;
  const specificBtn = row
    .getByRole('button', { name: pattern })
    .or(row.locator('button, [role="switch"]').filter({ hasText: pattern }))
    .first();

  if ((await specificBtn.count()) > 0) {
    await specificBtn.click();
    return;
  }

  const switchEl = row.getByRole('switch').first();
  if ((await switchEl.count()) > 0) {
    await switchEl.click();
    return;
  }

  const toggleBtn = row.locator('button').filter({ hasText: /ativo/i }).first();
  await expect(toggleBtn).toBeVisible();
  await toggleBtn.click();
}

test.describe('Portaria & Cozinha — Tier 2 BVA & Negative (F-16..F-20)', () => {
  test('[F-16][Tier 2] inactive student cannot be checked in on Portaria and leaves IDB attendance and snack stores empty', async ({
    page,
  }) => {
    const inactiveStudent = makeSyntheticStudent({
      id: 'stu-bva-ina',
      name: 'Aluno Inativo BVA',
      enrollment: '2026-BVA-INA',
      active: false,
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [inactiveStudent] } });

    await navigateOpenRoute(page, ROUTES.portaria);
    await page
      .getByTestId(TEST_IDS.PORTARIA_SEARCH_INPUT)
      .fill('2026-BVA-INA');

    const results = page.getByTestId(TEST_IDS.PORTARIA_SEARCH_RESULTS);
    const matchingItem = results
      .locator('button, [role="button"], [role="option"], li')
      .filter({ hasText: 'Aluno Inativo BVA' })
      .first();

    if ((await matchingItem.count()) > 0 && (await matchingItem.isVisible())) {
      await matchingItem.click();
      const yesBtn = page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES);
      if ((await yesBtn.count()) > 0 && (await yesBtn.isEnabled())) {
        await yesBtn.click();
      }
      await assertStatusBannerContains(page, 'portaria', /inativ/i);
    } else {
      await expect(results).not.toContainText('Aluno Inativo BVA');
    }

    const { attendances, snacks } = await readIdbStores(page);
    expect(attendances).toHaveLength(0);
    expect(snacks).toHaveLength(0);
  });

  test('[F-16][Tier 2] cross-shift arrival (tarde student in manha mode) logs under effectiveShift manha with explicit warning', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-bva-cross',
      name: 'Estudante Tarde Cruzado',
      enrollment: '2026-BVA-CRS',
      shift: 'tarde',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [student] } });

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('manha');
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-BVA-CRS',
      'Estudante Tarde Cruzado',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    const banner = page.getByTestId(TEST_IDS.PORTARIA_STATUS_BANNER);
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(/turno/i);
    await expect(banner).toContainText(/Tarde/i);
    await expect(banner).toContainText(/Manhã/i);

    const { attendances } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(attendances[0]!.shift).toBe('manha');
    expect(attendances[0]!.studentShiftSnapshot).toBe('tarde');
  });

  test('[F-16][Tier 2] integral student checks in independently under manha and tarde modes on the same date', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-bva-int',
      name: 'Integral BVA Duplo',
      enrollment: '2026-BVA-INT',
      shift: 'integral',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [student] } });

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('manha');
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-BVA-INT',
      'Integral BVA Duplo',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('tarde');
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-BVA-INT',
      'Integral BVA Duplo',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_NO).click();

    const { attendances, snacks } = await readIdbStores(page);
    expect(attendances).toHaveLength(2);
    expect(attendances.map((a) => a.shift).sort()).toEqual(['manha', 'tarde']);
    expect(snacks).toHaveLength(2);
    expect(snacks.map((s) => s.status).sort()).toEqual([
      'not_requested',
      'requested',
    ]);

    await navigateOpenRoute(page, ROUTES.cozinha);
    await page.getByTestId(TEST_IDS.COZINHA_SHIFT_FILTER).selectOption('todos');
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 2);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
  });

  test('[F-16][Tier 2] check-in after prior exceptional release on same (studentId, date, shift) preserves terminal exceptional status', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-bva-exfirst',
      name: 'Excepcional Antes Presenca',
      enrollment: '2026-BVA-EXF',
      shift: 'manha',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [student] } });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-BVA-EXF',
      'Excepcional Antes Presenca',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE).click();
    await assertStatusBannerContains(page, 'refeitorio', /excepcional/i);

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-BVA-EXF',
      'Excepcional Antes Presenca',
    );
    const yesBtn = page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES);
    if ((await yesBtn.count()) > 0 && (await yesBtn.isEnabled())) {
      await yesBtn.click();
    }

    const { attendances, snacks } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.status).toBe('exceptional');
    expect(snacks[0]!.isExceptional).toBe(true);

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 0);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 1);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 0);
  });

  test('[F-16][Tier 2] Portaria check-in succeeds 100% offline after SW precache and survives offline reload', async () => {
    const offline = await launchOfflineReadyContext(undefined, {
      goOffline: false,
    });
    try {
      const student = makeSyntheticStudent({
        id: 'stu-bva-off',
        name: 'Aluno Offline BVA',
        enrollment: '2026-BVA-OFF',
        shift: 'manha',
        descriptors: [],
      });
      await seedViaImport(offline.page, { data: { students: [student] } });
      await goOfflineAndReload(offline.context, offline.page);

      await expect(
        offline.page.getByTestId(TEST_IDS.OFFLINE_INDICATOR),
      ).toContainText(/offline/i);

      await navigateOpenRoute(offline.page, ROUTES.portaria);
      await searchAndSelectStudent(
        offline.page,
        'portaria',
        '2026-BVA-OFF',
        'Aluno Offline BVA',
      );
      await offline.page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
      await assertStatusBannerContains(
        offline.page,
        'portaria',
        /aluno offline bva/i,
      );

      await offline.page.reload({ waitUntil: 'domcontentloaded' });
      await navigateOpenRoute(offline.page, ROUTES.cozinha);
      await expect(
        offline.page.getByTestId(TEST_IDS.OFFLINE_INDICATOR),
      ).toContainText(/offline/i);
      await expectKpi(offline.page, TEST_IDS.KPI_PRESENTES, 1);
      await expectKpi(offline.page, TEST_IDS.KPI_SOLICITADOS, 1);
    } finally {
      await offline.cleanup();
    }
  });

  test('[F-17][Tier 2] rapid double-click on Portaria snack confirmation creates only one AttendanceRecord', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-bva-dbl',
      name: 'Duplo Clique',
      enrollment: '2026-BVA-DBL',
      shift: 'manha',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [student] } });

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-BVA-DBL', 'Duplo Clique');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).dblclick();

    await expect
      .poll(async () => (await readIdbStores(page)).attendances.length)
      .toBe(1);
    const { attendances, snacks } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(snacks).toHaveLength(1);

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
  });

  test('[F-17][Tier 2] blocks snack intent modification on Portaria after exceptional release', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-bva-blkex',
      name: 'Bloqueio Pos Excepcional',
      enrollment: '2026-BVA-BX',
      shift: 'manha',
      descriptors: [],
    });
    await seedViaImport(page, {
      data: {
        students: [student],
        attendances: [makeAttendanceRecord(student)],
        snacks: [makeSnackRecord(student, 'not_requested')],
      },
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-BVA-BX',
      'Bloqueio Pos Excepcional',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE).click();
    await assertStatusBannerContains(page, 'refeitorio', /excepcional/i);

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-BVA-BX',
      'Bloqueio Pos Excepcional',
    );

    const snackYesBtn = page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES);
    if ((await snackYesBtn.count()) > 0 && (await snackYesBtn.isVisible())) {
      if (await snackYesBtn.isEnabled()) {
        await snackYesBtn.click();
        await assertStatusBannerContains(
          page,
          'portaria',
          /entregue|retirad|liberado|excepcional/i,
        );
      } else {
        await expect(snackYesBtn).toBeDisabled();
      }
    } else {
      await assertStatusBannerContains(
        page,
        'portaria',
        /entregue|retirad|liberado|excepcional/i,
      );
    }

    const { attendances, snacks } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.status).toBe('exceptional');
  });

  test('[F-17][Tier 2] round-trip snack intent toggle (requested -> not_requested -> requested) keeps attendance unique', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-bva-rt',
      name: 'Alternancia Ida Volta',
      enrollment: '2026-BVA-RT',
      shift: 'manha',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [student] } });

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-BVA-RT',
      'Alternancia Ida Volta',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-BVA-RT',
      'Alternancia Ida Volta',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_NO).click();

    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-BVA-RT',
      'Alternancia Ida Volta',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    const { attendances, snacks } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.status).toBe('requested');
    expect(snacks[0]!.requestedAt).toBeTruthy();

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 1);
  });

  test('[F-17][Tier 2] duplicate attendance guard is scoped to today date and does not block check-in when historical attendance exists', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-bva-histguard',
      name: 'Historico Nao Bloqueia',
      enrollment: '2026-BVA-HG',
      shift: 'manha',
      descriptors: [],
    });
    const oldDate = '2026-10-10';
    await seedViaImport(page, {
      data: {
        students: [student],
        attendances: [makeAttendanceRecord(student, { date: oldDate })],
        snacks: [makeSnackRecord(student, 'delivered', { date: oldDate })],
      },
    });

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-BVA-HG',
      'Historico Nao Bloqueia',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
    await assertStatusBannerContains(
      page,
      'portaria',
      /historico nao bloqueia/i,
    );

    const today = localDateString();
    const { attendances, snacks } = await readIdbStores(page);
    expect(attendances).toHaveLength(2);
    expect(attendances.find((a) => a.date === oldDate)).toBeDefined();
    expect(attendances.find((a) => a.date === today)).toBeDefined();
    expect(snacks.find((s) => s.date === oldDate)?.status).toBe('delivered');
    expect(snacks.find((s) => s.date === today)?.status).toBe('requested');
  });

  test('[F-17][Tier 2] integral student checked in under auto mode (integral) vs explicit manha mode keeps distinct shift keys', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-bva-intkey',
      name: 'Integral Chaves Distintas',
      enrollment: '2026-BVA-IK',
      shift: 'integral',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [student] } });

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('auto');
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-BVA-IK',
      'Integral Chaves Distintas',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('manha');
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-BVA-IK',
      'Integral Chaves Distintas',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_NO).click();

    const { attendances, snacks } = await readIdbStores(page);
    expect(attendances).toHaveLength(2);
    expect(attendances.map((a) => a.shift).sort()).toEqual([
      'integral',
      'manha',
    ]);
    expect(snacks).toHaveLength(2);
    expect(snacks.map((s) => `${s.shift}:${s.status}`).sort()).toEqual([
      'integral:requested',
      'manha:not_requested',
    ]);
  });

  test('[F-18][Tier 2] exceptional release for absent student yields Presentes=0, Solicitados=0, Entregues=1, Pendentes=0', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-bva-abs',
      name: 'Ausente Excepcional',
      enrollment: '2026-BVA-ABS',
      shift: 'manha',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [student] } });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-BVA-ABS',
      'Ausente Excepcional',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE).click();
    await assertStatusBannerContains(page, 'refeitorio', /excepcional/i);

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 0);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 0);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 1);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 0);
  });

  test('[F-18][Tier 2] multiple exceptional releases with zero normal requests yield Solicitados=0, Pendentes=0, Entregues=N', async ({
    page,
  }) => {
    const studentsSeed = [1, 2, 3].map((idx) =>
      makeSyntheticStudent({
        id: `stu-bva-exn-${idx}`,
        name: `Excepcional N ${idx}`,
        enrollment: `2026-EXN-${idx}`,
        descriptors: [],
      }),
    );
    await seedViaImport(page, {
      data: {
        students: studentsSeed,
        attendances: studentsSeed.map((st) => makeAttendanceRecord(st)),
        snacks: studentsSeed.map((st) => makeSnackRecord(st, 'not_requested')),
      },
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    for (const st of studentsSeed) {
      await searchAndSelectStudent(page, 'refeitorio', st.enrollment, st.name);
      await page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE).click();
      await assertStatusBannerContains(page, 'refeitorio', /excepcional/i);
    }

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 3);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 0);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 3);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 0);
  });

  test('[F-18][Tier 2] deactivating student after check-in preserves historical Kitchen KPIs and snapshot roster row', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-bva-deact',
      name: 'Snapshot Desativado',
      enrollment: '2026-BVA-DEA',
      shift: 'manha',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [student] } });

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-BVA-DEA',
      'Snapshot Desativado',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await navigateOpenRoute(page, ROUTES.alunos);
    await deactivateAlunoViaRow(page, '2026-BVA-DEA');
    await expect
      .poll(async () => (await readIdbStores(page)).students[0]?.active)
      .toBe(false);

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 1);
    await expect(page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST)).toContainText(
      'Snapshot Desativado',
    );
    await expect(page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST)).toContainText(
      '2026-BVA-DEA',
    );
  });

  test('[F-18][Tier 2] Kitchen KPIs and date align under Brazil UTC-3 late-night boundary (22:30 local = next day UTC)', async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date('2026-11-17T22:30:00-03:00'));
    const student = makeSyntheticStudent({
      id: 'stu-bva-tz',
      name: 'Noturno Brasilia',
      enrollment: '2026-BVA-TZ',
      shift: 'tarde',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [student] } });

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-BVA-TZ',
      'Noturno Brasilia',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expect(page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT)).toHaveValue(
      '2026-11-17',
    );
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);

    const { attendances } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(attendances[0]!.date).toBe('2026-11-17');
  });

  test('[F-18][Tier 2] all-delivered day drives Pendentes to exact boundary 0 while Solicitados equals Entregues', async ({
    page,
  }) => {
    const studentsSeed = [1, 2, 3].map((idx) =>
      makeSyntheticStudent({
        id: `stu-bva-all-${idx}`,
        name: `Tudo Entregue ${idx}`,
        enrollment: `2026-ALL-${idx}`,
        descriptors: [],
      }),
    );
    await seedViaImport(page, {
      data: {
        students: studentsSeed,
        attendances: studentsSeed.map((st) => makeAttendanceRecord(st)),
        snacks: studentsSeed.map((st) => makeSnackRecord(st, 'requested')),
      },
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    for (const st of studentsSeed) {
      await searchAndSelectStudent(page, 'refeitorio', st.enrollment, st.name);
      await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
      await assertStatusBannerContains(page, 'refeitorio', /entregue|confirmad/i);
    }

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 3);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 3);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 3);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 0);
  });

  test('[F-19][Tier 2] shift filter groups by recorded effectiveShift rather than registered studentShiftSnapshot', async ({
    page,
  }) => {
    const integralStudent = makeSyntheticStudent({
      id: 'stu-bva-eff-i',
      name: 'Integral Em Manha',
      enrollment: '2026-EFF-I',
      shift: 'integral',
      descriptors: [],
    });
    const tardeStudent = makeSyntheticStudent({
      id: 'stu-bva-eff-t',
      name: 'Tarde Em Manha',
      enrollment: '2026-EFF-T',
      shift: 'tarde',
      descriptors: [],
    });
    await seedViaImport(page, {
      data: {
        students: [integralStudent, tardeStudent],
        attendances: [
          makeAttendanceRecord(integralStudent, { shift: 'manha' }),
          makeAttendanceRecord(tardeStudent, { shift: 'manha' }),
        ],
        snacks: [
          makeSnackRecord(integralStudent, 'requested', { shift: 'manha' }),
          makeSnackRecord(tardeStudent, 'not_requested', { shift: 'manha' }),
        ],
      },
    });

    await navigateOpenRoute(page, ROUTES.cozinha);
    const shiftFilter = page.getByTestId(TEST_IDS.COZINHA_SHIFT_FILTER);
    const roster = page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST);

    await shiftFilter.selectOption('manha');
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 2);
    await expect(roster).toContainText('Integral Em Manha');
    await expect(roster).toContainText('Tarde Em Manha');

    await shiftFilter.selectOption('tarde');
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 0);
    await expect(roster).not.toContainText('Tarde Em Manha');

    await shiftFilter.selectOption('integral');
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 0);
    await expect(roster).not.toContainText('Integral Em Manha');
  });

  test('[F-19][Tier 2] Kitchen roster renders absent student with exceptional snack without missing-attendance crash', async ({
    page,
  }) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    const student = makeSyntheticStudent({
      id: 'stu-bva-noatt',
      name: 'Sem Presenca Com Excepcional',
      enrollment: '2026-NOATT-1',
      descriptors: [],
    });
    await seedViaImport(page, {
      data: {
        students: [student],
        attendances: [],
        snacks: [makeSnackRecord(student, 'exceptional')],
      },
    });

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 0);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 1);
    const roster = page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST);
    await expect(roster).toContainText('Sem Presenca Com Excepcional');
    await expect(roster).toContainText(/excepcional/i);
    expect(pageErrors).toHaveLength(0);
  });

  test('[F-19][Tier 2] adjacent date boundaries (yesterday, today, tomorrow) never bleed across date filter', async ({
    page,
  }) => {
    const now = new Date();
    const yesterday = localDateString(addLocalDays(now, -1));
    const today = localDateString(now);
    const tomorrow = localDateString(addLocalDays(now, 1));

    const student = makeSyntheticStudent({
      id: 'stu-bva-adj',
      name: 'Aluno Tres Dias',
      enrollment: '2026-ADJ-1',
      descriptors: [],
    });
    await seedViaImport(page, {
      data: {
        students: [student],
        attendances: [
          makeAttendanceRecord(student, {
            id: 'att-yest',
            date: yesterday,
          }),
          makeAttendanceRecord(student, {
            id: 'att-tod',
            date: today,
          }),
          makeAttendanceRecord(student, {
            id: 'att-tom',
            date: tomorrow,
          }),
        ],
        snacks: [
          makeSnackRecord(student, 'not_requested', {
            id: 'snk-yest',
            date: yesterday,
          }),
          makeSnackRecord(student, 'requested', {
            id: 'snk-tod',
            date: today,
          }),
          makeSnackRecord(student, 'delivered', {
            id: 'snk-tom',
            date: tomorrow,
          }),
        ],
      },
    });

    await navigateOpenRoute(page, ROUTES.cozinha);
    const dateInput = page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT);
    const roster = page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST);

    await dateInput.fill(yesterday);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 0);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 0);
    await expect(roster).toContainText(/Não solicitado/i);

    await dateInput.fill(today);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 1);
    await expect(roster).toContainText(/Solicitado/i);

    await dateInput.fill(tomorrow);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 1);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 0);
    await expect(roster).toContainText(/Entregue/i);
  });

  test('[F-19][Tier 2] large 25-student roster across shifts renders on mobile 390x844 viewport with zero horizontal overflow', async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORTS.MOBILE_PORTRAIT);
    const shifts: Shift[] = ['manha', 'tarde', 'integral'];
    const studentsSeed = Array.from({ length: 25 }, (_, i) =>
      makeSyntheticStudent({
        id: `stu-bva-25-${i + 1}`,
        name: `Estudante Lista ${String(i + 1).padStart(2, '0')}`,
        enrollment: `2026-25-${String(i + 1).padStart(2, '0')}`,
        shift: shifts[i % shifts.length]!,
        descriptors: [],
      }),
    );

    await seedViaImport(page, {
      data: {
        students: studentsSeed,
        attendances: studentsSeed.map((st) => makeAttendanceRecord(st)),
        snacks: studentsSeed.map((st, idx) =>
          makeSnackRecord(st, idx % 2 === 0 ? 'requested' : 'not_requested'),
        ),
      },
    });

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 25);
    await expect(page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST)).toContainText(
      'Estudante Lista 25',
    );
    await assertNoHorizontalOverflow(page);
  });

  test('[F-19][Tier 2] future date and cleared date input in cozinha-date-input degrade gracefully without uncaught errors', async ({
    page,
  }) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    const today = localDateString();
    const student = makeSyntheticStudent({
      id: 'stu-bva-fut',
      name: 'Aluno Data Limite',
      enrollment: '2026-FUT-1',
      descriptors: [],
    });
    await seedViaImport(page, {
      data: {
        students: [student],
        attendances: [makeAttendanceRecord(student)],
        snacks: [makeSnackRecord(student, 'requested')],
      },
    });

    await navigateOpenRoute(page, ROUTES.cozinha);
    const dateInput = page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT);

    await dateInput.fill('2099-12-31');
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 0);

    await dateInput.fill('');
    await expect(page.getByTestId(TEST_IDS.KPI_PRESENTES)).toBeVisible();

    await dateInput.fill(today);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
    expect(pageErrors).toHaveLength(0);
  });

  test('[F-20][Tier 2] Tab A preserves active shift filter (manha) when Tab B mutates tarde and manha records', async ({
    page,
    context,
  }) => {
    const sM = makeSyntheticStudent({
      id: 'stu-bva-f20m',
      name: 'Sync Filtro Manha',
      enrollment: '2026-F20-M',
      shift: 'manha',
      descriptors: [],
    });
    const sT = makeSyntheticStudent({
      id: 'stu-bva-f20t',
      name: 'Sync Filtro Tarde',
      enrollment: '2026-F20-T',
      shift: 'tarde',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [sM, sT] } });

    await navigateOpenRoute(page, ROUTES.cozinha);
    const shiftFilter = page.getByTestId(TEST_IDS.COZINHA_SHIFT_FILTER);
    await shiftFilter.selectOption('manha');
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 0);

    const tabB = await context.newPage();
    try {
      await navigateOpenRoute(tabB, ROUTES.portaria);
      await searchAndSelectStudent(
        tabB,
        'portaria',
        '2026-F20-T',
        'Sync Filtro Tarde',
      );
      await tabB.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

      await searchAndSelectStudent(
        tabB,
        'portaria',
        '2026-F20-M',
        'Sync Filtro Manha',
      );
      await tabB.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

      await expect(shiftFilter).toHaveValue('manha');
      await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
      const roster = page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST);
      await expect(roster).toContainText('Sync Filtro Manha');
      await expect(roster).not.toContainText('Sync Filtro Tarde');
    } finally {
      await tabB.close();
    }
  });

  test('[F-20][Tier 2] burst of 5 sequential Portaria mutations in Tab B converges to exact KPIs in Tab A without dropped events', async ({
    page,
    context,
  }) => {
    const studentsSeed = [1, 2, 3, 4, 5].map((idx) =>
      makeSyntheticStudent({
        id: `stu-bva-burst-${idx}`,
        name: `Rajada ${idx}`,
        enrollment: `2026-BST-${idx}`,
        shift: 'manha',
        descriptors: [],
      }),
    );
    await seedViaImport(page, { data: { students: studentsSeed } });

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 0);

    const tabB = await context.newPage();
    try {
      await navigateOpenRoute(tabB, ROUTES.portaria);
      for (let i = 0; i < studentsSeed.length; i += 1) {
        const st = studentsSeed[i]!;
        await searchAndSelectStudent(tabB, 'portaria', st.enrollment, st.name);
        const btnId =
          i < 3 ? TEST_IDS.PORTARIA_SNACK_YES : TEST_IDS.PORTARIA_SNACK_NO;
        await tabB.getByTestId(btnId).click();
      }

      await expectKpi(page, TEST_IDS.KPI_PRESENTES, 5);
      await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 3);
      await expectKpi(page, TEST_IDS.KPI_PENDENTES, 3);
    } finally {
      await tabB.close();
    }
  });

  test('[F-20][Tier 2] live cross-tab sync works 100% offline with zero external network requests', async () => {
    const offline = await launchOfflineReadyContext(undefined, {
      goOffline: false,
    });
    try {
      const student = makeSyntheticStudent({
        id: 'stu-bva-offsync',
        name: 'Sync Offline Vivo',
        enrollment: '2026-OFFSYNC-1',
        shift: 'manha',
        descriptors: [],
      });
      await seedViaImport(offline.page, { data: { students: [student] } });
      await goOfflineAndReload(offline.context, offline.page);

      const auditA = attachExternalNetworkAudit(offline.page);
      const tabB = await offline.context.newPage();
      const auditB = attachExternalNetworkAudit(tabB);

      try {
        await navigateOpenRoute(offline.page, ROUTES.cozinha);
        await expect(
          offline.page.getByTestId(TEST_IDS.OFFLINE_INDICATOR),
        ).toContainText(/offline/i);
        await expectKpi(offline.page, TEST_IDS.KPI_PRESENTES, 0);

        await navigateOpenRoute(tabB, ROUTES.portaria);
        await searchAndSelectStudent(
          tabB,
          'portaria',
          '2026-OFFSYNC-1',
          'Sync Offline Vivo',
        );
        await tabB.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

        await expectKpi(offline.page, TEST_IDS.KPI_PRESENTES, 1);
        await expectKpi(offline.page, TEST_IDS.KPI_SOLICITADOS, 1);
        auditA.assertZeroExternalRequests();
        auditB.assertZeroExternalRequests();
      } finally {
        auditA.detach();
        auditB.detach();
        await tabB.close();
      }
    } finally {
      await offline.cleanup();
    }
  });

  test('[F-20][Tier 2] backup replace import in Tab B (Dados) refreshes open Cozinha Tab A live', async ({
    page,
    context,
  }) => {
    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 0);

    const s1 = makeSyntheticStudent({
      id: 'stu-bva-imp1',
      name: 'Import Live Um',
      enrollment: '2026-IMPL-1',
      descriptors: [],
    });
    const s2 = makeSyntheticStudent({
      id: 'stu-bva-imp2',
      name: 'Import Live Dois',
      enrollment: '2026-IMPL-2',
      descriptors: [],
    });

    const tabB = await context.newPage();
    try {
      await seedViaImport(tabB, {
        data: {
          students: [s1, s2],
          attendances: [makeAttendanceRecord(s1), makeAttendanceRecord(s2)],
          snacks: [
            makeSnackRecord(s1, 'requested'),
            makeSnackRecord(s2, 'delivered'),
          ],
        },
      });

      await expectKpi(page, TEST_IDS.KPI_PRESENTES, 2);
      await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 2);
      await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 1);
      await expectKpi(page, TEST_IDS.KPI_PENDENTES, 1);
    } finally {
      await tabB.close();
    }
  });

  test('[F-20][Tier 2] separate isolated BrowserContexts do not cross-contaminate IndexedDB or BroadcastChannel state', async ({
    browser,
  }) => {
    const ctx1 = await browser.newContext();
    const ctx2 = await browser.newContext();
    try {
      const page1 = await ctx1.newPage();
      const page2 = await ctx2.newPage();

      await navigateOpenRoute(page1, ROUTES.cozinha);
      await expectKpi(page1, TEST_IDS.KPI_PRESENTES, 0);

      const student = makeSyntheticStudent({
        id: 'stu-bva-iso',
        name: 'Isolamento Contexto',
        enrollment: '2026-ISO-1',
        descriptors: [],
      });
      await seedViaImport(page2, { data: { students: [student] } });
      await navigateOpenRoute(page2, ROUTES.portaria);
      await searchAndSelectStudent(
        page2,
        'portaria',
        '2026-ISO-1',
        'Isolamento Contexto',
      );
      await page2.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

      await navigateOpenRoute(page2, ROUTES.cozinha);
      await expectKpi(page2, TEST_IDS.KPI_PRESENTES, 1);

      await expectKpi(page1, TEST_IDS.KPI_PRESENTES, 0);
      expect((await readIdbStores(page1)).students).toHaveLength(0);
    } finally {
      await ctx1.close();
      await ctx2.close();
    }
  });
});
