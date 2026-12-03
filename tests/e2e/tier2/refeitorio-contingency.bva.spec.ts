import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  makeBackupPayloadV1,
  makeSyntheticStudent,
  type AttendanceRecord,
  type SnackRecord,
} from '../fixtures/backup-fixtures';
import {
  clearIndexedDb,
  importBackupViaUi,
  readIndexedDbSnapshot,
} from '../helpers/idb-backup';
import {
  VIEWPORTS,
  assertMinTouchTarget,
  assertNoHorizontalOverflow,
} from '../helpers/mobile-ergonomics';
import { attachExternalNetworkAudit } from '../helpers/network-audit';
import { launchOfflineReadyContext } from '../helpers/pwa-offline';
import {
  ROUTES,
  TEST_IDS,
  assertNoAuthPrompt,
  createStudentViaUi,
  navigateOpenRoute,
  searchAndSelectStudent,
} from '../helpers/school-ui';

function getSaoPauloDate(offsetDays = 0): string {
  const target = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(target);
}

function formatSaoPauloTimeHHMM(isoTimestamp: string): string {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(isoTimestamp));
}

async function resetAppState(page: Page): Promise<void> {
  await navigateOpenRoute(page, ROUTES.portaria);
  await clearIndexedDb(page);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId(TEST_IDS.NAV_PORTARIA)).toBeVisible();
}

async function readIdbSnacks(page: Page): Promise<SnackRecord[]> {
  const snapshot = await readIndexedDbSnapshot(page);
  return (snapshot.stores.snacks ?? []) as SnackRecord[];
}

async function readIdbAttendances(page: Page): Promise<AttendanceRecord[]> {
  const snapshot = await readIndexedDbSnapshot(page);
  return (snapshot.stores.attendances ?? []) as AttendanceRecord[];
}

async function readKpiNumber(page: Page, testId: string): Promise<number> {
  const locator = page.getByTestId(testId);
  await expect(locator).toBeVisible();
  const text = (await locator.innerText()).trim();
  const match = text.match(/\d+/);
  if (!match) {
    throw new Error(`Expected numeric KPI in "${testId}", got "${text}"`);
  }
  return Number.parseInt(match[0], 10);
}

async function tryClickIfActionable(locator: Locator): Promise<boolean> {
  if (
    (await locator.count()) > 0 &&
    (await locator.isVisible()) &&
    (await locator.isEnabled())
  ) {
    await locator.click();
    return true;
  }
  return false;
}

async function checkInStudentViaPortariaManual(
  page: Page,
  options: {
    query: string;
    selectText?: string | RegExp;
    shiftMode?: 'auto' | 'manha' | 'tarde' | 'integral';
    wantsSnack: boolean;
  },
): Promise<void> {
  await navigateOpenRoute(page, ROUTES.portaria);
  if (options.shiftMode) {
    await page
      .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
      .selectOption(options.shiftMode);
  }
  await searchAndSelectStudent(
    page,
    'portaria',
    options.query,
    options.selectText,
  );
  const snackBtn = page.getByTestId(
    options.wantsSnack ? TEST_IDS.PORTARIA_SNACK_YES : TEST_IDS.PORTARIA_SNACK_NO,
  );
  await expect(snackBtn).toBeEnabled();
  await snackBtn.click();
  await expect(page.getByTestId(TEST_IDS.PORTARIA_STATUS_BANNER)).toBeVisible();
}

test.describe('Refeitório, Contingency & Open Access — Tier 2 BVA (F-21..F-25)', () => {
  // ---------------------------------------------------------------------------
  // F-21: Snack Pickup & Confirmation BVA / Negative (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-21][Tier 2] Reject or redirect normal pickup when snack was not_requested on Portaria', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Eduardo Moura',
      enrollment: '2026-B21-NR',
      className: '6º Ano A',
      shift: 'manha',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '2026-B21-NR',
      selectText: 'Eduardo Moura',
      shiftMode: 'auto',
      wantsSnack: false,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(page, 'refeitorio', '2026-B21-NR', 'Eduardo Moura');

    const confirmBtn = page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP);
    await tryClickIfActionable(confirmBtn);

    const snacks = await readIdbSnacks(page);
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.status).toBe('not_requested');
    expect(snacks[0]!.deliveredAt).toBeUndefined();

    await navigateOpenRoute(page, ROUTES.cozinha);
    expect(await readKpiNumber(page, TEST_IDS.KPI_ENTREGUES)).toBe(0);
  });

  test('[F-21][Tier 2] Reject or redirect normal pickup when student has zero Portaria check-in', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Patricia Andrade',
      enrollment: '2026-B21-ABS',
      className: '7º Ano A',
      shift: 'tarde',
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-B21-ABS',
      'Patricia Andrade',
    );

    const confirmBtn = page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP);
    await tryClickIfActionable(confirmBtn);

    const snacks = await readIdbSnacks(page);
    expect(snacks).toHaveLength(0);

    await navigateOpenRoute(page, ROUTES.cozinha);
    expect(await readKpiNumber(page, TEST_IDS.KPI_ENTREGUES)).toBe(0);
  });

  test('[F-21][Tier 2] Cross-shift mismatch warning when manha student is picked up in tarde mode', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Bruno Carvalho',
      enrollment: '2026-B21-XSHIFT',
      className: '5º Ano A',
      shift: 'manha',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '2026-B21-XSHIFT',
      selectText: 'Bruno Carvalho',
      shiftMode: 'tarde',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await page
      .getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT)
      .selectOption('tarde');
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-B21-XSHIFT',
      'Bruno Carvalho',
    );

    const confirmBtn = page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP);
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    const banner = page.getByTestId(TEST_IDS.REFEITORIO_STATUS_BANNER);
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(/Manh[ãa]|Tarde|turno/i);

    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('delivered');
    const snacks = await readIdbSnacks(page);
    expect(snacks[0]!.shift).toBe('tarde');
  });

  test('[F-21][Tier 2] Unmatched shift isolation: Portaria manha request is not silently consumed by Refeitório tarde mode', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Clara Monteiro',
      enrollment: '2026-B21-ISOL',
      className: '4º Ano B',
      shift: 'manha',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '2026-B21-ISOL',
      selectText: 'Clara Monteiro',
      shiftMode: 'manha',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await page
      .getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT)
      .selectOption('tarde');
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-B21-ISOL',
      'Clara Monteiro',
    );

    await tryClickIfActionable(
      page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP),
    );

    const snacks = await readIdbSnacks(page);
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.shift).toBe('manha');
    expect(snacks[0]!.status).toBe('requested');
    expect(snacks[0]!.deliveredAt).toBeUndefined();
  });

  test('[F-21][Tier 2] Inactive student cannot complete normal snack pickup lookup', async ({
    page,
  }) => {
    await resetAppState(page);
    const today = getSaoPauloDate();
    const inactiveStudent = makeSyntheticStudent({
      id: 'stu-b21-inact',
      name: 'Marcos Inativo Lanche',
      enrollment: '2026-B21-INACT',
      shift: 'manha',
      descriptors: [],
      active: false,
    });
    const historicalSnack: SnackRecord = {
      id: 'snk-b21-inact',
      studentId: inactiveStudent.id,
      studentNameSnapshot: inactiveStudent.name,
      studentEnrollmentSnapshot: inactiveStudent.enrollment,
      studentClassSnapshot: inactiveStudent.className,
      studentShiftSnapshot: inactiveStudent.shift,
      date: today,
      shift: 'manha',
      status: 'requested',
      requestedAt: '2026-11-17T10:00:00.000Z',
      isExceptional: false,
      updatedAt: '2026-11-17T10:00:00.000Z',
    };
    const payload = makeBackupPayloadV1({
      data: {
        students: [inactiveStudent],
        snacks: [historicalSnack],
      },
    });
    await importBackupViaUi(page, payload, 'replace');
    await expect
      .poll(async () => (await readIdbSnacks(page)).length)
      .toBe(1);

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await page
      .getByTestId(TEST_IDS.REFEITORIO_SEARCH_INPUT)
      .fill('2026-B21-INACT');

    const results = page.getByTestId(TEST_IDS.REFEITORIO_SEARCH_RESULTS);
    await expect(results).not.toContainText('Marcos Inativo Lanche');

    const snacksAfter = await readIdbSnacks(page);
    expect(snacksAfter).toHaveLength(1);
    expect(snacksAfter[0]!.status).toBe('requested');
  });

  // ---------------------------------------------------------------------------
  // F-22: Duplicate Pickup Blocking BVA / Negative (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-22][Tier 2] Integral fallback duplicate block: delivered in auto mode blocks subsequent manha lookup', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Diego Santana',
      enrollment: '2026-B22-INTBLK',
      className: 'Integral 1',
      shift: 'integral',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '2026-B22-INTBLK',
      selectText: 'Diego Santana',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await page.getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT).selectOption('auto');
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-B22-INTBLK',
      'Diego Santana',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();

    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('delivered');
    const originalDeliveredAt = (await readIdbSnacks(page))[0]!.deliveredAt!;
    const expectedHHMM = formatSaoPauloTimeHHMM(originalDeliveredAt);

    await page
      .getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT)
      .selectOption('manha');
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-B22-INTBLK',
      'Diego Santana',
    );
    await tryClickIfActionable(
      page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP),
    );
    await tryClickIfActionable(
      page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE),
    );

    const banner = page.getByTestId(TEST_IDS.REFEITORIO_STATUS_BANNER);
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(expectedHHMM);

    const snacksAfter = await readIdbSnacks(page);
    expect(snacksAfter).toHaveLength(1);
    expect(snacksAfter[0]!.deliveredAt).toBe(originalDeliveredAt);
  });

  test('[F-22][Tier 2] Shift boundary isolation: integral student delivered in manha can pick up separate tarde snack', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Amanda Lopes',
      enrollment: '2026-B22-SPLIT',
      className: 'Integral 2',
      shift: 'integral',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '2026-B22-SPLIT',
      selectText: 'Amanda Lopes',
      shiftMode: 'manha',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await page
      .getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT)
      .selectOption('manha');
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-B22-SPLIT',
      'Amanda Lopes',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('delivered');

    await checkInStudentViaPortariaManual(page, {
      query: '2026-B22-SPLIT',
      selectText: 'Amanda Lopes',
      shiftMode: 'tarde',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await page
      .getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT)
      .selectOption('tarde');
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-B22-SPLIT',
      'Amanda Lopes',
    );
    const confirmTarde = page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP);
    await expect(confirmTarde).toBeEnabled();
    await confirmTarde.click();

    await expect
      .poll(
        async () =>
          (await readIdbSnacks(page)).filter((s) => s.status === 'delivered')
            .length,
      )
      .toBe(2);

    const shifts = (await readIdbSnacks(page)).map((s) => s.shift).sort();
    expect(shifts).toEqual(['manha', 'tarde']);

    await navigateOpenRoute(page, ROUTES.cozinha);
    await page.getByTestId(TEST_IDS.COZINHA_SHIFT_FILTER).selectOption('todos');
    expect(await readKpiNumber(page, TEST_IDS.KPI_ENTREGUES)).toBe(2);
  });

  test('[F-22][Tier 2] Date boundary isolation: student blocked yesterday can pick up today', async ({
    page,
  }) => {
    await resetAppState(page);
    const yesterday = getSaoPauloDate(-1);
    const today = getSaoPauloDate(0);
    const student = makeSyntheticStudent({
      id: 'stu-b22-yday',
      name: 'Gustavo Azevedo',
      enrollment: '2026-B22-YDAY',
      shift: 'manha',
      descriptors: [],
    });
    const yesterdayAttendance: AttendanceRecord = {
      id: 'att-b22-yday',
      studentId: student.id,
      studentNameSnapshot: student.name,
      studentEnrollmentSnapshot: student.enrollment,
      studentClassSnapshot: student.className,
      studentShiftSnapshot: student.shift,
      date: yesterday,
      shift: 'manha',
      checkedInAt: '2026-11-16T10:00:00.000Z',
      method: 'manual',
    };
    const yesterdaySnack: SnackRecord = {
      id: 'snk-b22-yday',
      studentId: student.id,
      studentNameSnapshot: student.name,
      studentEnrollmentSnapshot: student.enrollment,
      studentClassSnapshot: student.className,
      studentShiftSnapshot: student.shift,
      date: yesterday,
      shift: 'manha',
      status: 'delivered',
      requestedAt: '2026-11-16T10:00:00.000Z',
      deliveredAt: '2026-11-16T13:00:00.000Z',
      deliveryMethod: 'manual',
      isExceptional: false,
      updatedAt: '2026-11-16T13:00:00.000Z',
    };
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({
        data: {
          students: [student],
          attendances: [yesterdayAttendance],
          snacks: [yesterdaySnack],
        },
      }),
      'replace',
    );
    await expect
      .poll(async () => (await readIdbSnacks(page)).length)
      .toBe(1);

    await checkInStudentViaPortariaManual(page, {
      query: '2026-B22-YDAY',
      selectText: 'Gustavo Azevedo',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-B22-YDAY',
      'Gustavo Azevedo',
    );
    const confirmBtn = page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP);
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    await expect
      .poll(
        async () =>
          (await readIdbSnacks(page)).filter((s) => s.status === 'delivered')
            .length,
      )
      .toBe(2);

    const snacks = await readIdbSnacks(page);
    expect(snacks.map((s) => s.date).sort()).toEqual([yesterday, today].sort());
  });

  test('[F-22][Tier 2] Student isolation: Student A blocked does not block Student B in same shift', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Aluno Bloqueado A',
      enrollment: '2026-B22-SA',
      className: '6º Ano A',
      shift: 'manha',
    });
    await createStudentViaUi(page, {
      name: 'Aluno Elegivel B',
      enrollment: '2026-B22-SB',
      className: '6º Ano A',
      shift: 'manha',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '2026-B22-SA',
      selectText: 'Aluno Bloqueado A',
      shiftMode: 'auto',
      wantsSnack: true,
    });
    await checkInStudentViaPortariaManual(page, {
      query: '2026-B22-SB',
      selectText: 'Aluno Elegivel B',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-B22-SA',
      'Aluno Bloqueado A',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
    await expect
      .poll(
        async () =>
          (await readIdbSnacks(page)).filter((s) => s.status === 'delivered')
            .length,
      )
      .toBe(1);

    // Re-select Student A (blocked), then immediately select Student B
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-B22-SA',
      'Aluno Bloqueado A',
    );
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-B22-SB',
      'Aluno Elegivel B',
    );
    const confirmB = page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP);
    await expect(confirmB).toBeEnabled();
    await confirmB.click();

    await expect
      .poll(
        async () =>
          (await readIdbSnacks(page)).filter((s) => s.status === 'delivered')
            .length,
      )
      .toBe(2);
    await navigateOpenRoute(page, ROUTES.cozinha);
    expect(await readKpiNumber(page, TEST_IDS.KPI_ENTREGUES)).toBe(2);
  });

  test('[F-22][Tier 2] Rapid double-click on confirm-pickup creates only one delivery and preserves first deliveredAt', async ({
    page,
  }) => {
    await resetAppState(page);
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await createStudentViaUi(page, {
      name: 'Renata Campos',
      enrollment: '2026-B22-DBL',
      className: '7º Ano B',
      shift: 'manha',
    });
    await checkInStudentViaPortariaManual(page, {
      query: '2026-B22-DBL',
      selectText: 'Renata Campos',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(page, 'refeitorio', '2026-B22-DBL', 'Renata Campos');
    const confirmBtn = page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP);
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.dblclick();

    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('delivered');
    const snacks = await readIdbSnacks(page);
    expect(snacks).toHaveLength(1);
    expect(pageErrors).toHaveLength(0);

    await navigateOpenRoute(page, ROUTES.cozinha);
    expect(await readKpiNumber(page, TEST_IDS.KPI_ENTREGUES)).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // F-23: Exceptional Employee Release BVA / Negative (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-23][Tier 2] Exceptional release unavailable or blocked when snack is already requested', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Igor Martins',
      enrollment: '2026-B23-REQ',
      className: '6º Ano B',
      shift: 'manha',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '2026-B23-REQ',
      selectText: 'Igor Martins',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(page, 'refeitorio', '2026-B23-REQ', 'Igor Martins');

    const excBtn = page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE);
    const excCount = await excBtn.count();
    if (excCount > 0 && (await excBtn.isVisible())) {
      expect(await excBtn.isDisabled()).toBe(true);
    }

    const confirmBtn = page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP);
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('delivered');
    const snacks = await readIdbSnacks(page);
    expect(snacks[0]!.isExceptional).toBe(false);
  });

  test('[F-23][Tier 2] Exceptional release blocked after normal delivery (duplicate lock)', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Joao Victor',
      enrollment: '2026-B23-DEL',
      className: '8º Ano A',
      shift: 'manha',
    });
    await checkInStudentViaPortariaManual(page, {
      query: '2026-B23-DEL',
      selectText: 'Joao Victor',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(page, 'refeitorio', '2026-B23-DEL', 'Joao Victor');
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('delivered');
    const originalDeliveredAt = (await readIdbSnacks(page))[0]!.deliveredAt!;

    await searchAndSelectStudent(page, 'refeitorio', '2026-B23-DEL', 'Joao Victor');
    await tryClickIfActionable(
      page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE),
    );

    const snacksAfter = await readIdbSnacks(page);
    expect(snacksAfter).toHaveLength(1);
    expect(snacksAfter[0]!.status).toBe('delivered');
    expect(snacksAfter[0]!.isExceptional).toBe(false);
    expect(snacksAfter[0]!.deliveredAt).toBe(originalDeliveredAt);
  });

  test('[F-23][Tier 2] Exceptional release blocked after prior exceptional release (duplicate lock)', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Vanessa Pires',
      enrollment: '2026-B23-2EXC',
      className: '9º Ano A',
      shift: 'manha',
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(page, 'refeitorio', '2026-B23-2EXC', 'Vanessa Pires');
    await page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE).click();
    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('exceptional');
    const originalDeliveredAt = (await readIdbSnacks(page))[0]!.deliveredAt!;
    const expectedHHMM = formatSaoPauloTimeHHMM(originalDeliveredAt);

    await searchAndSelectStudent(page, 'refeitorio', '2026-B23-2EXC', 'Vanessa Pires');
    await tryClickIfActionable(
      page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE),
    );

    const banner = page.getByTestId(TEST_IDS.REFEITORIO_STATUS_BANNER);
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(expectedHHMM);

    const snacksAfter = await readIdbSnacks(page);
    expect(snacksAfter).toHaveLength(1);
    expect(snacksAfter[0]!.deliveredAt).toBe(originalDeliveredAt);
  });

  test('[F-23][Tier 2] Exceptional release followed by later Portaria check-in preserves terminal exceptional snack', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Caio Farias',
      enrollment: '2026-B23-PRE',
      className: '5º Ano C',
      shift: 'manha',
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(page, 'refeitorio', '2026-B23-PRE', 'Caio Farias');
    await page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE).click();
    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('exceptional');
    const originalDeliveredAt = (await readIdbSnacks(page))[0]!.deliveredAt!;

    await checkInStudentViaPortariaManual(page, {
      query: '2026-B23-PRE',
      selectText: 'Caio Farias',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    const attendances = await readIdbAttendances(page);
    const snacks = await readIdbSnacks(page);
    expect(attendances).toHaveLength(1);
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.status).toBe('exceptional');
    expect(snacks[0]!.isExceptional).toBe(true);
    expect(snacks[0]!.deliveredAt).toBe(originalDeliveredAt);
  });

  test('[F-23][Tier 2] Exceptional release works offline without camera or auth prompts', async ({}) => {
    const handle = await launchOfflineReadyContext(undefined, {
      goOffline: true,
      waitForModelsCached: true,
    });
    try {
      const { page } = handle;
      const audit = attachExternalNetworkAudit(page);
      try {
        await createStudentViaUi(page, {
          name: 'Livia Offline',
          enrollment: '2026-B23-OFF',
          className: '3º Ano B',
          shift: 'manha',
        });

        await navigateOpenRoute(page, ROUTES.refeitorio);
        await searchAndSelectStudent(
          page,
          'refeitorio',
          '2026-B23-OFF',
          'Livia Offline',
        );
        await page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE).click();

        await expect
          .poll(async () => (await readIdbSnacks(page))[0]?.status)
          .toBe('exceptional');
        await assertNoAuthPrompt(page);
        audit.assertZeroExternalRequests();
      } finally {
        audit.detach();
      }
    } finally {
      await handle.cleanup();
    }
  });

  // ---------------------------------------------------------------------------
  // F-24: Manual Name/Matrícula Contingency BVA / Negative (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-24][Tier 2] Case-insensitive and extra-whitespace matrícula search on Portaria and Refeitório', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Rodrigo Almeida',
      enrollment: '2026-MAT-042',
      className: '7º Ano C',
      shift: 'manha',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '  2026-mat-042  ',
      selectText: 'Rodrigo Almeida',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '  2026-MAT-042  ',
      'Rodrigo Almeida',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('delivered');
  });

  test('[F-24][Tier 2] Partial substring search differentiates multiple students accurately', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Ana Paula Silva',
      enrollment: '2026-B24-101',
      className: '5º Ano A',
      shift: 'manha',
    });
    await createStudentViaUi(page, {
      name: 'Ana Beatriz Souza',
      enrollment: '2026-B24-102',
      className: '5º Ano B',
      shift: 'manha',
    });

    await navigateOpenRoute(page, ROUTES.portaria);
    const searchInput = page.getByTestId(TEST_IDS.PORTARIA_SEARCH_INPUT);
    const results = page.getByTestId(TEST_IDS.PORTARIA_SEARCH_RESULTS);

    await searchInput.fill('Ana');
    await expect(results).toContainText('Ana Paula Silva');
    await expect(results).toContainText('Ana Beatriz Souza');

    await searchInput.fill('Beatriz');
    await expect(results).toContainText('Ana Beatriz Souza');
    await expect(results).not.toContainText('Ana Paula Silva');
  });

  test('[F-24][Tier 2] Inactive student excluded from Portaria and Refeitório manual search', async ({
    page,
  }) => {
    await resetAppState(page);
    const activeStudent = makeSyntheticStudent({
      id: 'stu-b24-act',
      name: 'Lucas Ativo',
      enrollment: '2026-B24-ACT',
      shift: 'manha',
      descriptors: [],
      active: true,
    });
    const inactiveStudent = makeSyntheticStudent({
      id: 'stu-b24-inact',
      name: 'Carlos Inativo',
      enrollment: '999002',
      shift: 'manha',
      descriptors: [],
      active: false,
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({
        data: { students: [activeStudent, inactiveStudent] },
      }),
      'replace',
    );
    await expect
      .poll(async () => ((await readIndexedDbSnapshot(page)).stores.students ?? []).length)
      .toBe(2);

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SEARCH_INPUT).fill('Carlos');
    await expect(
      page.getByTestId(TEST_IDS.PORTARIA_SEARCH_RESULTS),
    ).not.toContainText('Carlos Inativo');

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await page.getByTestId(TEST_IDS.REFEITORIO_SEARCH_INPUT).fill('999002');
    await expect(
      page.getByTestId(TEST_IDS.REFEITORIO_SEARCH_RESULTS),
    ).not.toContainText('Carlos Inativo');

    expect(await readIdbAttendances(page)).toHaveLength(0);
    expect(await readIdbSnacks(page)).toHaveLength(0);
  });

  test('[F-24][Tier 2] Whitespace-only or non-matching query produces no false selection or records', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Maria Clara',
      enrollment: '2026-B24-MC',
      className: '4º Ano A',
      shift: 'manha',
    });

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SEARCH_INPUT).fill('   ');
    await expect(
      page.getByTestId(TEST_IDS.PORTARIA_SEARCH_RESULTS),
    ).not.toContainText('Maria Clara');
    await page
      .getByTestId(TEST_IDS.PORTARIA_SEARCH_INPUT)
      .fill('ZZZZ-INEXISTENTE-999');
    await expect(
      page.getByTestId(TEST_IDS.PORTARIA_SEARCH_RESULTS),
    ).not.toContainText('Maria Clara');

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await page
      .getByTestId(TEST_IDS.REFEITORIO_SEARCH_INPUT)
      .fill('ZZZZ-INEXISTENTE-999');
    await expect(
      page.getByTestId(TEST_IDS.REFEITORIO_SEARCH_RESULTS),
    ).not.toContainText('Maria Clara');

    expect(await readIdbAttendances(page)).toHaveLength(0);
    expect(await readIdbSnacks(page)).toHaveLength(0);
  });

  test('[F-24][Tier 2] Zero-width characters in search query still match accented student name', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'João Pedro Martins',
      enrollment: '2026-B24-ZW',
      className: '6º Ano B',
      shift: 'manha',
    });

    await checkInStudentViaPortariaManual(page, {
      query: 'Jo\u200Bão',
      selectText: 'João Pedro Martins',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      'jo\uFEFFao pedro',
      'João Pedro Martins',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('delivered');
  });

  // ---------------------------------------------------------------------------
  // F-25: Open Administrative Access BVA / Negative (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-25][Tier 2] Deep-link hard reload directly on /cozinha, /alunos, and /dados preserves open access', async ({
    page,
  }) => {
    for (const route of [ROUTES.cozinha, ROUTES.alunos, ROUTES.dados]) {
      await navigateOpenRoute(page, route);
      await page.reload({ waitUntil: 'domcontentloaded' });
      expect(new URL(page.url()).pathname).toBe(route);
      await assertNoAuthPrompt(page);
    }
  });

  test('[F-25][Tier 2] Unknown routes fallback openly to /portaria with zero auth wall', async ({
    page,
  }) => {
    for (const bogusRoute of ['/login', '/admin', '/rota-inexistente']) {
      await page.goto(bogusRoute, { waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId(TEST_IDS.NAV_PORTARIA)).toBeVisible();
      expect(new URL(page.url()).pathname).toBe(ROUTES.portaria);
      await assertNoAuthPrompt(page);
    }
  });

  test('[F-25][Tier 2] Open access holds in offline mode after Service Worker activation', async ({}) => {
    const handle = await launchOfflineReadyContext(undefined, {
      goOffline: true,
      waitForModelsCached: true,
    });
    try {
      const { page } = handle;
      await expect(page.getByTestId(TEST_IDS.OFFLINE_INDICATOR)).toBeVisible();

      for (const route of [
        ROUTES.portaria,
        ROUTES.refeitorio,
        ROUTES.cozinha,
        ROUTES.alunos,
        ROUTES.dados,
      ]) {
        await navigateOpenRoute(page, route);
        await expect(page.getByTestId(TEST_IDS.OFFLINE_INDICATOR)).toBeVisible();
        await assertNoAuthPrompt(page);
      }
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-25][Tier 2] Open access and nav touch targets hold on mobile portrait (390x844) and tablet totem (768x1024)', async ({
    page,
  }) => {
    for (const viewport of [VIEWPORTS.MOBILE_PORTRAIT, VIEWPORTS.TABLET_TOTEM]) {
      await page.setViewportSize(viewport);
      for (const route of [
        ROUTES.portaria,
        ROUTES.refeitorio,
        ROUTES.cozinha,
        ROUTES.alunos,
        ROUTES.dados,
      ]) {
        await navigateOpenRoute(page, route);
        await assertNoHorizontalOverflow(page);
        await assertMinTouchTarget(page.getByTestId(TEST_IDS.NAV_PORTARIA));
        await assertMinTouchTarget(page.getByTestId(TEST_IDS.NAV_ALUNOS));
        await assertMinTouchTarget(page.getByTestId(TEST_IDS.NAV_DADOS));
      }
    }
  });

  test('[F-25][Tier 2] Sensitive operations (threshold update, replace import, exceptional release) execute without PIN modal', async ({
    page,
  }) => {
    await resetAppState(page);
    await navigateOpenRoute(page, ROUTES.dados);
    await page.getByTestId(TEST_IDS.DADOS_THRESHOLD_INPUT).fill('0.52');
    await page.getByTestId(TEST_IDS.DADOS_SAVE_SETTINGS).click();
    await assertNoAuthPrompt(page);

    const seededStudent = makeSyntheticStudent({
      id: 'stu-b25-sens',
      name: 'Lucas Sem Pin',
      enrollment: '2026-B25-PIN',
      shift: 'manha',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [seededStudent] } }),
      'replace',
    );
    await expect
      .poll(async () => ((await readIndexedDbSnapshot(page)).stores.students ?? []).length)
      .toBe(1);
    await assertNoAuthPrompt(page);

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(page, 'refeitorio', '2026-B25-PIN', 'Lucas Sem Pin');
    await page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE).click();
    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('exceptional');
    await assertNoAuthPrompt(page);
  });
});
