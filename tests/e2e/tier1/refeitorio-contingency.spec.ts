import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  FIXTURE_PATHS,
  makeBackupPayloadV1,
  makeSyntheticStudent,
  type SnackRecord,
  type Student,
} from '../fixtures/backup-fixtures';
import { launchCameraContext } from '../helpers/camera-context';
import {
  clearIndexedDb,
  importBackupViaUi,
  readIndexedDbSnapshot,
} from '../helpers/idb-backup';
import {
  VIEWPORTS,
  assertNoHorizontalOverflow,
} from '../helpers/mobile-ergonomics';
import {
  ROUTES,
  TEST_IDS,
  assertNoAuthPrompt,
  assertStatusBannerContains,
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

async function readIdbStudents(page: Page): Promise<Student[]> {
  const snapshot = await readIndexedDbSnapshot(page);
  return (snapshot.stores.students ?? []) as Student[];
}

async function readIdbSnacks(page: Page): Promise<SnackRecord[]> {
  const snapshot = await readIndexedDbSnapshot(page);
  return (snapshot.stores.snacks ?? []) as SnackRecord[];
}

async function waitForSnackCount(page: Page, expectedCount: number): Promise<SnackRecord[]> {
  await expect
    .poll(async () => (await readIdbSnacks(page)).length, { timeout: 15_000 })
    .toBe(expectedCount);
  return readIdbSnacks(page);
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

test.describe('Refeitório, Contingency & Open Access — Tier 1 (F-21..F-25)', () => {
  // ---------------------------------------------------------------------------
  // F-21: Snack Pickup & Confirmation (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-21][Tier 1] Confirm requested snack pickup via manual selection in auto mode', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Lucas Ferreira Lima',
      enrollment: '2026-F21-01',
      className: '6º Ano A',
      shift: 'manha',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '2026-F21-01',
      selectText: 'Lucas Ferreira Lima',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await page.getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT).selectOption('auto');
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-F21-01',
      'Lucas Ferreira Lima',
    );

    const confirmBtn = page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP);
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    await expect(
      page.getByTestId(TEST_IDS.REFEITORIO_STATUS_BANNER),
    ).toBeVisible();

    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('delivered');
    const snacks = await readIdbSnacks(page);
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.isExceptional).toBe(false);
    expect(snacks[0]!.deliveryMethod).toBe('manual');
    expect(typeof snacks[0]!.deliveredAt).toBe('string');
    expect(Number.isNaN(Date.parse(snacks[0]!.deliveredAt!))).toBe(false);

    await navigateOpenRoute(page, ROUTES.cozinha);
    await page
      .getByTestId(TEST_IDS.COZINHA_DATE_INPUT)
      .fill(getSaoPauloDate());
    await page.getByTestId(TEST_IDS.COZINHA_SHIFT_FILTER).selectOption('todos');

    expect(await readKpiNumber(page, TEST_IDS.KPI_PRESENTES)).toBe(1);
    expect(await readKpiNumber(page, TEST_IDS.KPI_SOLICITADOS)).toBe(1);
    expect(await readKpiNumber(page, TEST_IDS.KPI_ENTREGUES)).toBe(1);
    expect(await readKpiNumber(page, TEST_IDS.KPI_PENDENTES)).toBe(0);
  });

  test('[F-21][Tier 1] Confirm requested snack pickup via facial recognition scan', async ({}) => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      const { page } = handle;
      await resetAppState(page);
      await createStudentViaUi(page, {
        name: 'Mariana Costa Dias',
        enrollment: '2026-F21-FACE',
        className: '7º Ano B',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });

      await navigateOpenRoute(page, ROUTES.portaria);
      await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('auto');
      const snackYesBtn = page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES);
      await expect(snackYesBtn).toBeEnabled({ timeout: 25_000 });
      await snackYesBtn.click();
      await waitForSnackCount(page, 1);

      await navigateOpenRoute(page, ROUTES.refeitorio);
      await page
        .getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT)
        .selectOption('auto');
      const confirmBtn = page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP);
      await expect(confirmBtn).toBeEnabled({ timeout: 25_000 });
      await confirmBtn.click();

      await expect
        .poll(async () => (await readIdbSnacks(page))[0]?.status, {
          timeout: 15_000,
        })
        .toBe('delivered');
      const snacks = await readIdbSnacks(page);
      expect(snacks[0]!.deliveryMethod).toBe('face');
      expect(snacks[0]!.isExceptional).toBe(false);
      expect(typeof snacks[0]!.deliveredAt).toBe('string');

      await navigateOpenRoute(page, ROUTES.cozinha);
      expect(await readKpiNumber(page, TEST_IDS.KPI_ENTREGUES)).toBe(1);
      expect(await readKpiNumber(page, TEST_IDS.KPI_PENDENTES)).toBe(0);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-21][Tier 1] Integral fallback: Portaria in auto mode -> Refeitório in manha mode', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Gabriel Rocha Alves',
      enrollment: '2026-F21-INT-M',
      className: 'Integral 1',
      shift: 'integral',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '2026-F21-INT-M',
      selectText: 'Gabriel Rocha Alves',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await page
      .getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT)
      .selectOption('manha');
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-F21-INT-M',
      'Gabriel Rocha Alves',
    );

    const confirmBtn = page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP);
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('delivered');
    const snacks = await readIdbSnacks(page);
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.shift).toBe('integral');
    expect(snacks[0]!.isExceptional).toBe(false);

    await navigateOpenRoute(page, ROUTES.cozinha);
    await page.getByTestId(TEST_IDS.COZINHA_SHIFT_FILTER).selectOption('todos');
    expect(await readKpiNumber(page, TEST_IDS.KPI_SOLICITADOS)).toBe(1);
    expect(await readKpiNumber(page, TEST_IDS.KPI_ENTREGUES)).toBe(1);
    expect(await readKpiNumber(page, TEST_IDS.KPI_PENDENTES)).toBe(0);
  });

  test('[F-21][Tier 1] Integral fallback: Portaria in auto mode -> Refeitório in tarde mode', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Sofia Mendes Duarte',
      enrollment: '2026-F21-INT-T',
      className: 'Integral 2',
      shift: 'integral',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '2026-F21-INT-T',
      selectText: 'Sofia Mendes Duarte',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await page
      .getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT)
      .selectOption('tarde');
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-F21-INT-T',
      'Sofia Mendes Duarte',
    );

    const confirmBtn = page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP);
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('delivered');
    const snacks = await readIdbSnacks(page);
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.shift).toBe('integral');
    expect(typeof snacks[0]!.deliveredAt).toBe('string');

    await navigateOpenRoute(page, ROUTES.cozinha);
    const requested = await readKpiNumber(page, TEST_IDS.KPI_SOLICITADOS);
    const delivered = await readKpiNumber(page, TEST_IDS.KPI_ENTREGUES);
    const pending = await readKpiNumber(page, TEST_IDS.KPI_PENDENTES);
    expect(requested).toBe(1);
    expect(delivered).toBe(1);
    expect(pending).toBe(0);
    expect(requested).toBe(pending + delivered);
  });

  test('[F-21][Tier 1] Sequential pickups across explicit shifts reconcile Cozinha KPIs', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Rafael Nunes',
      enrollment: '2026-F21-M1',
      className: '4º Ano A',
      shift: 'manha',
    });
    await createStudentViaUi(page, {
      name: 'Camila Teixeira',
      enrollment: '2026-F21-T1',
      className: '4º Ano B',
      shift: 'tarde',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '2026-F21-M1',
      selectText: 'Rafael Nunes',
      shiftMode: 'manha',
      wantsSnack: true,
    });
    await checkInStudentViaPortariaManual(page, {
      query: '2026-F21-T1',
      selectText: 'Camila Teixeira',
      shiftMode: 'tarde',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await page
      .getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT)
      .selectOption('manha');
    await searchAndSelectStudent(page, 'refeitorio', '2026-F21-M1', 'Rafael Nunes');
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();

    await page
      .getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT)
      .selectOption('tarde');
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-F21-T1',
      'Camila Teixeira',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();

    await expect
      .poll(async () =>
        (await readIdbSnacks(page)).filter((s) => s.status === 'delivered').length,
      )
      .toBe(2);

    await navigateOpenRoute(page, ROUTES.cozinha);
    await page.getByTestId(TEST_IDS.COZINHA_SHIFT_FILTER).selectOption('todos');
    expect(await readKpiNumber(page, TEST_IDS.KPI_PRESENTES)).toBe(2);
    expect(await readKpiNumber(page, TEST_IDS.KPI_SOLICITADOS)).toBe(2);
    expect(await readKpiNumber(page, TEST_IDS.KPI_ENTREGUES)).toBe(2);
    expect(await readKpiNumber(page, TEST_IDS.KPI_PENDENTES)).toBe(0);

    await page.getByTestId(TEST_IDS.COZINHA_SHIFT_FILTER).selectOption('manha');
    expect(await readKpiNumber(page, TEST_IDS.KPI_PRESENTES)).toBe(1);
    expect(await readKpiNumber(page, TEST_IDS.KPI_ENTREGUES)).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // F-22: Duplicate Pickup Blocking (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-22][Tier 1] Block second manual normal pickup on same (studentId, date, shift) with deliveredAt', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Beatriz Cardoso',
      enrollment: '2026-F22-01',
      className: '8º Ano A',
      shift: 'manha',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '2026-F22-01',
      selectText: 'Beatriz Cardoso',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-F22-01',
      'Beatriz Cardoso',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();

    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('delivered');
    const firstSnacks = await readIdbSnacks(page);
    const originalDeliveredAt = firstSnacks[0]!.deliveredAt!;
    const expectedHHMM = formatSaoPauloTimeHHMM(originalDeliveredAt);

    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-F22-01',
      'Beatriz Cardoso',
    );
    await tryClickIfActionable(
      page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP),
    );

    const banner = page.getByTestId(TEST_IDS.REFEITORIO_STATUS_BANNER);
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(
      new RegExp(`${expectedHHMM}|entregue|retirado|bloqueado|j[aá]`, 'i'),
    );
    await expect(banner).toContainText(expectedHHMM);

    const afterSnacks = await readIdbSnacks(page);
    expect(afterSnacks).toHaveLength(1);
    expect(afterSnacks[0]!.deliveredAt).toBe(originalDeliveredAt);
  });

  test('[F-22][Tier 1] Block second face-scan pickup after initial normal delivery', async ({}) => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      const { page } = handle;
      await resetAppState(page);
      await createStudentViaUi(page, {
        name: 'Henrique Vieira',
        enrollment: '2026-F22-FACE',
        className: '8º Ano B',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });

      await navigateOpenRoute(page, ROUTES.portaria);
      await expect(page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES)).toBeEnabled({
        timeout: 25_000,
      });
      await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
      await waitForSnackCount(page, 1);

      await navigateOpenRoute(page, ROUTES.refeitorio);
      await expect(
        page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP),
      ).toBeEnabled({ timeout: 25_000 });
      await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();

      await expect
        .poll(async () => (await readIdbSnacks(page))[0]?.status)
        .toBe('delivered');
      const originalDeliveredAt = (await readIdbSnacks(page))[0]!.deliveredAt!;
      const expectedHHMM = formatSaoPauloTimeHHMM(originalDeliveredAt);

      // Re-enter Refeitório to trigger fresh camera recognition scan
      await navigateOpenRoute(page, ROUTES.cozinha);
      await navigateOpenRoute(page, ROUTES.refeitorio);

      const banner = page.getByTestId(TEST_IDS.REFEITORIO_STATUS_BANNER);
      await expect(banner).toBeVisible({ timeout: 25_000 });
      await expect(banner).toContainText(expectedHHMM, { timeout: 25_000 });

      const afterSnacks = await readIdbSnacks(page);
      expect(afterSnacks).toHaveLength(1);
      expect(afterSnacks[0]!.deliveredAt).toBe(originalDeliveredAt);

      await navigateOpenRoute(page, ROUTES.cozinha);
      expect(await readKpiNumber(page, TEST_IDS.KPI_ENTREGUES)).toBe(1);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-22][Tier 1] Block subsequent normal and exceptional pickup after exceptional release', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Larissa Gomes',
      enrollment: '2026-F22-EXC',
      className: '9º Ano A',
      shift: 'manha',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '2026-F22-EXC',
      selectText: 'Larissa Gomes',
      shiftMode: 'auto',
      wantsSnack: false,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(page, 'refeitorio', '2026-F22-EXC', 'Larissa Gomes');
    const excBtn = page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE);
    await expect(excBtn).toBeEnabled();
    await excBtn.click();

    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('exceptional');
    const originalDeliveredAt = (await readIdbSnacks(page))[0]!.deliveredAt!;
    const expectedHHMM = formatSaoPauloTimeHHMM(originalDeliveredAt);

    await searchAndSelectStudent(page, 'refeitorio', '2026-F22-EXC', 'Larissa Gomes');
    await tryClickIfActionable(
      page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP),
    );
    await tryClickIfActionable(excBtn);

    const banner = page.getByTestId(TEST_IDS.REFEITORIO_STATUS_BANNER);
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(expectedHHMM);

    const snacksAfter = await readIdbSnacks(page);
    expect(snacksAfter).toHaveLength(1);
    expect(snacksAfter[0]!.status).toBe('exceptional');
    expect(snacksAfter[0]!.deliveredAt).toBe(originalDeliveredAt);

    await navigateOpenRoute(page, ROUTES.cozinha);
    expect(await readKpiNumber(page, TEST_IDS.KPI_ENTREGUES)).toBe(1);
  });

  test('[F-22][Tier 1] Duplicate block persists across full page reload', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Thiago Ribeiro',
      enrollment: '2026-F22-REL',
      className: '5º Ano B',
      shift: 'tarde',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '2026-F22-REL',
      selectText: 'Thiago Ribeiro',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(page, 'refeitorio', '2026-F22-REL', 'Thiago Ribeiro');
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('delivered');
    const originalDeliveredAt = (await readIdbSnacks(page))[0]!.deliveredAt!;
    const expectedHHMM = formatSaoPauloTimeHHMM(originalDeliveredAt);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await searchAndSelectStudent(page, 'refeitorio', '2026-F22-REL', 'Thiago Ribeiro');
    await tryClickIfActionable(
      page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP),
    );

    const banner = page.getByTestId(TEST_IDS.REFEITORIO_STATUS_BANNER);
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(expectedHHMM);

    const snacks = await readIdbSnacks(page);
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.deliveredAt).toBe(originalDeliveredAt);
  });

  test('[F-22][Tier 1] Portaria duplicate check-in after snack delivery preserves delivered state', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Juliana Araujo',
      enrollment: '2026-F22-PORT',
      className: '6º Ano C',
      shift: 'manha',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '2026-F22-PORT',
      selectText: 'Juliana Araujo',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-F22-PORT',
      'Juliana Araujo',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('delivered');
    const originalDeliveredAt = (await readIdbSnacks(page))[0]!.deliveredAt!;

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-F22-PORT', 'Juliana Araujo');
    await tryClickIfActionable(page.getByTestId(TEST_IDS.PORTARIA_SNACK_NO));

    await assertStatusBannerContains(
      page,
      'portaria',
      /entregue|retirad|lanche|presen[çc]a/i,
    );

    const snacks = await readIdbSnacks(page);
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.status).toBe('delivered');
    expect(snacks[0]!.deliveredAt).toBe(originalDeliveredAt);
  });

  // ---------------------------------------------------------------------------
  // F-23: Exceptional Employee Release (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-23][Tier 1] Exceptional release for student with Portaria not_requested without PIN/login', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Pedro Henrique Silva',
      enrollment: '2026-F23-01',
      className: '7º Ano A',
      shift: 'manha',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '2026-F23-01',
      selectText: 'Pedro Henrique Silva',
      shiftMode: 'auto',
      wantsSnack: false,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-F23-01',
      'Pedro Henrique Silva',
    );
    await assertNoAuthPrompt(page);

    const excBtn = page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE);
    await expect(excBtn).toBeEnabled();
    await excBtn.click();
    await assertNoAuthPrompt(page);

    await expect(
      page.getByTestId(TEST_IDS.REFEITORIO_STATUS_BANNER),
    ).toBeVisible();

    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('exceptional');
    const snacks = await readIdbSnacks(page);
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.isExceptional).toBe(true);
    expect(snacks[0]!.deliveryMethod).toBe('manual');
    expect(typeof snacks[0]!.deliveredAt).toBe('string');
  });

  test('[F-23][Tier 1] Exceptional release for student with NO prior Portaria attendance', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Camila Barros',
      enrollment: '2026-F23-NOPORT',
      className: '5º Ano C',
      shift: 'manha',
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-F23-NOPORT',
      'Camila Barros',
    );

    const excBtn = page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE);
    await expect(excBtn).toBeEnabled();
    await excBtn.click();

    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('exceptional');
    const snapshot = await readIndexedDbSnapshot(page);
    expect((snapshot.stores.attendances ?? [])).toHaveLength(0);
    const snacks = (snapshot.stores.snacks ?? []) as SnackRecord[];
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.isExceptional).toBe(true);
    expect(typeof snacks[0]!.deliveredAt).toBe('string');
  });

  test('[F-23][Tier 1] Exceptional release preserves Kitchen forecast and pending math invariants', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Aluno Previsao',
      enrollment: '2026-F23-PREV',
      className: '6º Ano A',
      shift: 'manha',
    });
    await createStudentViaUi(page, {
      name: 'Aluno Excepcional',
      enrollment: '2026-F23-EXCK',
      className: '6º Ano A',
      shift: 'manha',
    });

    await checkInStudentViaPortariaManual(page, {
      query: '2026-F23-PREV',
      selectText: 'Aluno Previsao',
      shiftMode: 'auto',
      wantsSnack: true,
    });
    await checkInStudentViaPortariaManual(page, {
      query: '2026-F23-EXCK',
      selectText: 'Aluno Excepcional',
      shiftMode: 'auto',
      wantsSnack: false,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-F23-EXCK',
      'Aluno Excepcional',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE).click();
    await expect
      .poll(
        async () =>
          (await readIdbSnacks(page)).filter((s) => s.status === 'exceptional')
            .length,
      )
      .toBe(1);

    await navigateOpenRoute(page, ROUTES.cozinha);
    await page.getByTestId(TEST_IDS.COZINHA_SHIFT_FILTER).selectOption('todos');

    expect(await readKpiNumber(page, TEST_IDS.KPI_PRESENTES)).toBe(2);
    expect(await readKpiNumber(page, TEST_IDS.KPI_SOLICITADOS)).toBe(1);
    expect(await readKpiNumber(page, TEST_IDS.KPI_ENTREGUES)).toBe(1);
    expect(await readKpiNumber(page, TEST_IDS.KPI_PENDENTES)).toBe(1);
  });

  test('[F-23][Tier 1] Exceptional release via face scan identification', async ({}) => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      const { page } = handle;
      await resetAppState(page);
      await createStudentViaUi(page, {
        name: 'Bianca Moura',
        enrollment: '2026-F23-FACE',
        className: '9º Ano B',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });

      await navigateOpenRoute(page, ROUTES.portaria);
      await expect(page.getByTestId(TEST_IDS.PORTARIA_SNACK_NO)).toBeEnabled({
        timeout: 25_000,
      });
      await page.getByTestId(TEST_IDS.PORTARIA_SNACK_NO).click();
      await waitForSnackCount(page, 1);

      await navigateOpenRoute(page, ROUTES.refeitorio);
      const excBtn = page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE);
      await expect(excBtn).toBeEnabled({ timeout: 25_000 });
      await excBtn.click();

      await expect
        .poll(async () => (await readIdbSnacks(page))[0]?.status, {
          timeout: 15_000,
        })
        .toBe('exceptional');
      const snacks = await readIdbSnacks(page);
      expect(snacks[0]!.isExceptional).toBe(true);
      expect(snacks[0]!.deliveryMethod).toBe('face');
      expect(typeof snacks[0]!.deliveredAt).toBe('string');
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-23][Tier 1] Exceptional release works in explicit shift mode for integral student', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Vinicius Prado',
      enrollment: '2026-F23-INT',
      className: 'Integral 3',
      shift: 'integral',
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await page
      .getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT)
      .selectOption('manha');
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-F23-INT',
      'Vinicius Prado',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE).click();

    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('exceptional');
    const snacks = await readIdbSnacks(page);
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.shift).toBe('manha');
    expect(snacks[0]!.isExceptional).toBe(true);

    await navigateOpenRoute(page, ROUTES.cozinha);
    await page.getByTestId(TEST_IDS.COZINHA_SHIFT_FILTER).selectOption('manha');
    expect(await readKpiNumber(page, TEST_IDS.KPI_ENTREGUES)).toBe(1);
    expect(await readKpiNumber(page, TEST_IDS.KPI_SOLICITADOS)).toBe(0);
    expect(await readKpiNumber(page, TEST_IDS.KPI_PENDENTES)).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // F-24: Manual Name/Matrícula Contingency (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-24][Tier 1] Manual name search and check-in on Portaria for student with 0 biometrics', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Mateus Oliveira Santos',
      enrollment: '2026-F24-01',
      className: '3º Ano A',
      shift: 'manha',
    });

    const students = await readIdbStudents(page);
    expect(students).toHaveLength(1);
    expect(students[0]!.descriptors).toEqual([]);

    await checkInStudentViaPortariaManual(page, {
      query: 'Mateus Oliveira',
      selectText: 'Mateus Oliveira Santos',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    const snapshot = await readIndexedDbSnapshot(page);
    const attendances = (snapshot.stores.attendances ?? []) as Array<{
      method: string;
    }>;
    const snacks = (snapshot.stores.snacks ?? []) as SnackRecord[];
    expect(attendances).toHaveLength(1);
    expect(attendances[0]!.method).toBe('manual');
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.status).toBe('requested');
  });

  test('[F-24][Tier 1] Manual matrícula search and snack pickup on Refeitório', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Fernanda Moraes',
      enrollment: '2026-MAT-778',
      className: '5º Ano A',
      shift: 'tarde',
    });

    await checkInStudentViaPortariaManual(page, {
      query: 'Fernanda Moraes',
      selectText: 'Fernanda Moraes',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-MAT-778',
      'Fernanda Moraes',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();

    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('delivered');
    const snacks = await readIdbSnacks(page);
    expect(snacks[0]!.deliveryMethod).toBe('manual');
  });

  test('[F-24][Tier 1] Accent-insensitive and case-insensitive name search on Portaria and Refeitório', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'José Antônio Conceição',
      enrollment: '2026-F24-ACC',
      className: '8º Ano C',
      shift: 'manha',
    });

    await checkInStudentViaPortariaManual(page, {
      query: 'jose antonio',
      selectText: 'José Antônio Conceição',
      shiftMode: 'auto',
      wantsSnack: true,
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      'CONCEICAO',
      'José Antônio Conceição',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();

    await expect
      .poll(async () => (await readIdbSnacks(page))[0]?.status)
      .toBe('delivered');
  });

  test('[F-24][Tier 1] Full Portaria -> Cozinha -> Refeitório manual contingency with denied camera permission', async ({}) => {
    const handle = await launchCameraContext({
      denyPermission: true,
      viewport: VIEWPORTS.MOBILE_PORTRAIT,
    });
    try {
      const { page } = handle;
      await resetAppState(page);
      await createStudentViaUi(page, {
        name: 'Helena Castro',
        enrollment: '2026-F24-DENY',
        className: '2º Ano A',
        shift: 'manha',
      });

      await checkInStudentViaPortariaManual(page, {
        query: 'Helena Castro',
        selectText: 'Helena Castro',
        shiftMode: 'auto',
        wantsSnack: true,
      });
      await assertNoHorizontalOverflow(page);

      await navigateOpenRoute(page, ROUTES.cozinha);
      expect(await readKpiNumber(page, TEST_IDS.KPI_PRESENTES)).toBe(1);
      expect(await readKpiNumber(page, TEST_IDS.KPI_PENDENTES)).toBe(1);

      await navigateOpenRoute(page, ROUTES.refeitorio);
      await searchAndSelectStudent(
        page,
        'refeitorio',
        '2026-F24-DENY',
        'Helena Castro',
      );
      await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
      await assertNoHorizontalOverflow(page);

      await expect
        .poll(async () => (await readIdbSnacks(page))[0]?.status)
        .toBe('delivered');
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-24][Tier 1] Full manual contingency with missing camera hardware (NotFoundError)', async ({}) => {
    const handle = await launchCameraContext({ noCamera: true });
    try {
      const { page } = handle;
      await resetAppState(page);
      await createStudentViaUi(page, {
        name: 'Daniel Siqueira',
        enrollment: '2026-F24-NOCAM',
        className: '1º Ano B',
        shift: 'tarde',
      });

      await checkInStudentViaPortariaManual(page, {
        query: '2026-F24-NOCAM',
        selectText: 'Daniel Siqueira',
        shiftMode: 'auto',
        wantsSnack: false,
      });

      await navigateOpenRoute(page, ROUTES.refeitorio);
      await searchAndSelectStudent(
        page,
        'refeitorio',
        'Daniel Siqueira',
        'Daniel Siqueira',
      );
      await page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE).click();

      await expect
        .poll(async () => (await readIdbSnacks(page))[0]?.status)
        .toBe('exceptional');
    } finally {
      await handle.cleanup();
    }
  });

  // ---------------------------------------------------------------------------
  // F-25: Open Administrative Access (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-25][Tier 1] Root "/" lands on "/portaria" with open navigation to all 5 areas', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.home);
    expect(new URL(page.url()).pathname).toBe(ROUTES.portaria);

    await expect(page.getByTestId(TEST_IDS.NAV_PORTARIA)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.NAV_REFEITORIO)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.NAV_COZINHA)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.NAV_ALUNOS)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.NAV_DADOS)).toBeVisible();
    await assertNoAuthPrompt(page);
  });

  test('[F-25][Tier 1] Direct navigation to /portaria and /refeitorio requires zero login/PIN', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.portaria);
    await expect(page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.PORTARIA_SEARCH_INPUT)).toBeVisible();

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await expect(
      page.getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT),
    ).toBeVisible();
    await expect(
      page.getByTestId(TEST_IDS.REFEITORIO_SEARCH_INPUT),
    ).toBeVisible();
    await assertNoAuthPrompt(page);
  });

  test('[F-25][Tier 1] Direct navigation to /cozinha requires zero login/PIN', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.cozinha);
    await expect(page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.COZINHA_SHIFT_FILTER)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.KPI_PRESENTES)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.KPI_SOLICITADOS)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.KPI_ENTREGUES)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.KPI_PENDENTES)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST)).toBeVisible();
    await assertNoAuthPrompt(page);
  });

  test('[F-25][Tier 1] Direct navigation to /alunos and student creation without PIN/password', async ({
    page,
  }) => {
    await resetAppState(page);
    await navigateOpenRoute(page, ROUTES.alunos);
    await expect(page.getByTestId(TEST_IDS.ALUNO_FORM_NAME)).toBeVisible();
    await createStudentViaUi(page, {
      name: 'Alice Acesso Aberto',
      enrollment: '2026-F25-OPEN',
      className: '4º Ano A',
      shift: 'manha',
    });
    await assertNoAuthPrompt(page);
  });

  test('[F-25][Tier 1] Direct navigation to /dados and export/settings controls without PIN/password', async ({
    page,
  }) => {
    await resetAppState(page);
    const seedPayload = makeBackupPayloadV1({
      data: {
        students: [makeSyntheticStudent({ id: 'stu-f25', enrollment: '2026-F25-D' })],
      },
    });
    await importBackupViaUi(page, seedPayload, 'replace');
    await expect
      .poll(async () => (await readIdbStudents(page)).length)
      .toBe(1);

    await navigateOpenRoute(page, ROUTES.dados);
    await expect(page.getByTestId(TEST_IDS.DADOS_EXPORT_BTN)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.DADOS_IMPORT_INPUT)).toBeAttached();
    await expect(page.getByTestId(TEST_IDS.DADOS_THRESHOLD_INPUT)).toBeVisible();
    await expect(page.getByTestId(TEST_IDS.DADOS_SAVE_SETTINGS)).toBeVisible();
    await assertNoAuthPrompt(page);
  });
});
