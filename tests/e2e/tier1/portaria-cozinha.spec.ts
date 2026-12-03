import { expect, test, type Page } from '@playwright/test';
import {
  FIXTURE_PATHS,
  makeBackupPayloadV1,
  makeSyntheticStudent,
  type AttendanceRecord,
  type BackupPayloadOverrides,
  type Shift,
  type SnackRecord,
  type SnackStatus,
  type Student,
} from '../fixtures/backup-fixtures';
import { launchCameraContext } from '../helpers/camera-context';
import {
  importBackupViaUi,
  readIndexedDbSnapshot,
} from '../helpers/idb-backup';
import {
  ROUTES,
  TEST_IDS,
  assertStatusBannerContains,
  createStudentViaUi,
  navigateOpenRoute,
  searchAndSelectStudent,
} from '../helpers/school-ui';

function localDateString(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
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

test.describe('Portaria & Cozinha — Tier 1 (F-16..F-20)', () => {
  test('[F-16][Tier 1] manual check-in with snack requested (Sim) creates attendance and snack records and updates Kitchen forecast', async ({
    page,
  }) => {
    const today = localDateString();
    const student = makeSyntheticStudent({
      id: 'stu-f16-1',
      name: 'Alice Ferreira',
      enrollment: '2026-F16-1',
      shift: 'manha',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [student] } });

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('manha');
    await searchAndSelectStudent(page, 'portaria', '2026-F16-1', 'Alice Ferreira');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await assertStatusBannerContains(page, 'portaria', /alice ferreira/i);

    const { attendances, snacks } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(attendances[0]!.method).toBe('manual');
    expect(attendances[0]!.shift).toBe('manha');
    expect(attendances[0]!.date).toBe(today);

    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.status).toBe('requested');
    expect(snacks[0]!.requestedAt).toBeTruthy();
    expect(snacks[0]!.isExceptional).toBe(false);

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 0);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 1);
  });

  test('[F-16][Tier 1] manual check-in without snack (Nao) records not_requested snack and increments only Presentes', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-f16-2',
      name: 'Bruno Cardoso',
      enrollment: '2026-F16-2',
      shift: 'tarde',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [student] } });

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('auto');
    await searchAndSelectStudent(page, 'portaria', '2026-F16-2', 'Bruno Cardoso');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_NO).click();

    await assertStatusBannerContains(page, 'portaria', /bruno cardoso/i);

    const { attendances, snacks } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(attendances[0]!.shift).toBe('tarde');
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.status).toBe('not_requested');
    expect(snacks[0]!.requestedAt).toBeUndefined();

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 0);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 0);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 0);
  });

  test('[F-16][Tier 1] facial recognition check-in via fake camera stream (face-a.y4m) identifies student and records method=face', async () => {
    const cam = await launchCameraContext({ y4mPath: FIXTURE_PATHS.FACE_A_Y4M });
    try {
      await navigateOpenRoute(cam.page, ROUTES.alunos);
      await createStudentViaUi(cam.page, {
        name: 'Camila Reconhecida',
        enrollment: '2026-F16-FACE',
        className: '5º Ano A',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });

      await navigateOpenRoute(cam.page, ROUTES.portaria);
      const snackYesBtn = cam.page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES);
      await expect(snackYesBtn).toBeVisible({ timeout: 25_000 });
      await expect(snackYesBtn).toBeEnabled({ timeout: 25_000 });
      await snackYesBtn.click();

      await assertStatusBannerContains(
        cam.page,
        'portaria',
        /camila reconhecida/i,
      );

      const { attendances, snacks } = await readIdbStores(cam.page);
      expect(attendances).toHaveLength(1);
      expect(attendances[0]!.method).toBe('face');
      expect(typeof attendances[0]!.matchDistance).toBe('number');
      expect(attendances[0]!.matchDistance!).toBeLessThanOrEqual(0.55);
      expect(snacks).toHaveLength(1);
      expect(snacks[0]!.status).toBe('requested');
    } finally {
      await cam.cleanup();
    }
  });

  test('[F-16][Tier 1] check-in in auto mode resolves effectiveShift from each student registered shift', async ({
    page,
  }) => {
    const studentsSeed = [
      makeSyntheticStudent({
        id: 'stu-f16-am',
        name: 'Estudante Manha',
        enrollment: '2026-F16-AM',
        shift: 'manha',
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-f16-at',
        name: 'Estudante Tarde',
        enrollment: '2026-F16-AT',
        shift: 'tarde',
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-f16-ai',
        name: 'Estudante Integral',
        enrollment: '2026-F16-AI',
        shift: 'integral',
        descriptors: [],
      }),
    ];
    await seedViaImport(page, { data: { students: studentsSeed } });

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('auto');

    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-F16-AM',
      'Estudante Manha',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-F16-AT',
      'Estudante Tarde',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_NO).click();

    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-F16-AI',
      'Estudante Integral',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    const { attendances, snacks } = await readIdbStores(page);
    expect(attendances.map((a) => a.shift).sort()).toEqual([
      'integral',
      'manha',
      'tarde',
    ]);
    expect(snacks.map((s) => s.shift).sort()).toEqual([
      'integral',
      'manha',
      'tarde',
    ]);

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 3);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 2);
  });

  test('[F-16][Tier 1] Portaria check-in records persist across full page reload', async ({
    page,
  }) => {
    const s1 = makeSyntheticStudent({
      id: 'stu-f16-r1',
      name: 'Daniela Persist',
      enrollment: '2026-F16-R1',
      shift: 'manha',
      descriptors: [],
    });
    const s2 = makeSyntheticStudent({
      id: 'stu-f16-r2',
      name: 'Eduardo Persist',
      enrollment: '2026-F16-R2',
      shift: 'manha',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [s1, s2] } });

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-F16-R1',
      'Daniela Persist',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-F16-R2',
      'Eduardo Persist',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_NO).click();

    await page.reload({ waitUntil: 'domcontentloaded' });
    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 2);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);

    const { attendances, snacks } = await readIdbStores(page);
    expect(attendances).toHaveLength(2);
    expect(snacks).toHaveLength(2);
  });

  test('[F-17][Tier 1] re-identifying checked-in student via manual search blocks duplicate AttendanceRecord and shows timestamp', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-f17-1',
      name: 'Fabiana Duarte',
      enrollment: '2026-F17-1',
      shift: 'manha',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [student] } });

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-F17-1', 'Fabiana Duarte');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await searchAndSelectStudent(page, 'portaria', '2026-F17-1', 'Fabiana Duarte');
    const banner = page.getByTestId(TEST_IDS.PORTARIA_STATUS_BANNER);
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(/\d{2}:\d{2}/);

    const { attendances } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
  });

  test('[F-17][Tier 1] updating snack intent from not_requested to requested on re-identification updates SnackRecord and Kitchen forecast', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-f17-2',
      name: 'Gustavo Vieira',
      enrollment: '2026-F17-2',
      shift: 'manha',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [student] } });

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-F17-2', 'Gustavo Vieira');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_NO).click();
    expect((await readIdbStores(page)).snacks[0]!.status).toBe('not_requested');

    await searchAndSelectStudent(page, 'portaria', '2026-F17-2', 'Gustavo Vieira');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
    await assertStatusBannerContains(page, 'portaria', /gustavo vieira/i);

    const { attendances, snacks } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.status).toBe('requested');

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 1);
  });

  test('[F-17][Tier 1] updating snack intent from requested to not_requested before pickup clears pending snack from Kitchen', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-f17-3',
      name: 'Helena Castro',
      enrollment: '2026-F17-3',
      shift: 'manha',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [student] } });

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-F17-3', 'Helena Castro');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 1);

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-F17-3', 'Helena Castro');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_NO).click();

    const { attendances, snacks } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(snacks[0]!.status).toBe('not_requested');

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 0);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 0);
  });

  test('[F-17][Tier 1] re-scanning same student via camera (face-a.y4m) prevents duplicate AttendanceRecord', async () => {
    const cam = await launchCameraContext({ y4mPath: FIXTURE_PATHS.FACE_A_Y4M });
    try {
      await navigateOpenRoute(cam.page, ROUTES.alunos);
      await createStudentViaUi(cam.page, {
        name: 'Isabela Camera',
        enrollment: '2026-F17-CAM',
        className: '5º Ano B',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });

      await navigateOpenRoute(cam.page, ROUTES.portaria);
      const yesBtn = cam.page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES);
      await expect(yesBtn).toBeVisible({ timeout: 25_000 });
      await expect(yesBtn).toBeEnabled({ timeout: 25_000 });
      await yesBtn.click();
      await expect
        .poll(async () => (await readIdbStores(cam.page)).attendances.length)
        .toBe(1);

      await cam.page.reload({ waitUntil: 'domcontentloaded' });
      const banner = cam.page.getByTestId(TEST_IDS.PORTARIA_STATUS_BANNER);
      await expect(banner).toBeVisible({ timeout: 25_000 });
      await expect(banner).toContainText(/isabela camera/i);

      const { attendances } = await readIdbStores(cam.page);
      expect(attendances).toHaveLength(1);
    } finally {
      await cam.cleanup();
    }
  });

  test('[F-17][Tier 1] blocks changing snack intent on Portaria after snack has been delivered at Refeitorio', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-f17-5',
      name: 'Joao Entregue',
      enrollment: '2026-F17-5',
      shift: 'manha',
      descriptors: [],
    });
    const att = makeAttendanceRecord(student);
    const snk = makeSnackRecord(student, 'requested');
    await seedViaImport(page, {
      data: {
        students: [student],
        attendances: [att],
        snacks: [snk],
      },
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(page, 'refeitorio', '2026-F17-5', 'Joao Entregue');
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
    await assertStatusBannerContains(page, 'refeitorio', /entregue|confirmad/i);

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-F17-5', 'Joao Entregue');

    const snackNoBtn = page.getByTestId(TEST_IDS.PORTARIA_SNACK_NO);
    if ((await snackNoBtn.count()) > 0 && (await snackNoBtn.isVisible())) {
      if (await snackNoBtn.isEnabled()) {
        await snackNoBtn.click();
        await assertStatusBannerContains(page, 'portaria', /entregue|retirad/i);
      } else {
        await expect(snackNoBtn).toBeDisabled();
      }
    } else {
      await assertStatusBannerContains(page, 'portaria', /entregue|retirad/i);
    }

    const { attendances, snacks } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.status).toBe('delivered');
  });

  test('[F-18][Tier 1] empty school day displays zero across all four Kitchen KPIs', async ({
    page,
  }) => {
    const s1 = makeSyntheticStudent({
      id: 'stu-f18-e1',
      name: 'Sem Presenca 1',
      enrollment: '2026-F18-E1',
      descriptors: [],
    });
    const s2 = makeSyntheticStudent({
      id: 'stu-f18-e2',
      name: 'Sem Presenca 2',
      enrollment: '2026-F18-E2',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [s1, s2] } });

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 0);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 0);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 0);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 0);
  });

  test('[F-18][Tier 1] Kitchen KPIs reflect mixed requested and not_requested check-ins', async ({
    page,
  }) => {
    const studentsSeed = [
      makeSyntheticStudent({
        id: 'stu-f18-m1',
        name: 'Mix Um',
        enrollment: '2026-F18-M1',
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-f18-m2',
        name: 'Mix Dois',
        enrollment: '2026-F18-M2',
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-f18-m3',
        name: 'Mix Tres',
        enrollment: '2026-F18-M3',
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-f18-m4',
        name: 'Mix Quatro Ausente',
        enrollment: '2026-F18-M4',
        descriptors: [],
      }),
    ];
    await seedViaImport(page, { data: { students: studentsSeed } });

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-F18-M1', 'Mix Um');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await searchAndSelectStudent(page, 'portaria', '2026-F18-M2', 'Mix Dois');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await searchAndSelectStudent(page, 'portaria', '2026-F18-M3', 'Mix Tres');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_NO).click();

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 3);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 2);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 0);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 2);
  });

  test('[F-18][Tier 1] normal snack pickup moves count from Pendentes to Entregues while Solicitados remains constant', async ({
    page,
  }) => {
    const s1 = makeSyntheticStudent({
      id: 'stu-f18-n1',
      name: 'Pickup Um',
      enrollment: '2026-F18-N1',
      descriptors: [],
    });
    const s2 = makeSyntheticStudent({
      id: 'stu-f18-n2',
      name: 'Pickup Dois',
      enrollment: '2026-F18-N2',
      descriptors: [],
    });
    const s3 = makeSyntheticStudent({
      id: 'stu-f18-n3',
      name: 'Sem Lanche Tres',
      enrollment: '2026-F18-N3',
      descriptors: [],
    });
    await seedViaImport(page, {
      data: {
        students: [s1, s2, s3],
        attendances: [
          makeAttendanceRecord(s1),
          makeAttendanceRecord(s2),
          makeAttendanceRecord(s3),
        ],
        snacks: [
          makeSnackRecord(s1, 'requested'),
          makeSnackRecord(s2, 'requested'),
          makeSnackRecord(s3, 'not_requested'),
        ],
      },
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(page, 'refeitorio', '2026-F18-N1', 'Pickup Um');
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
    await assertStatusBannerContains(page, 'refeitorio', /entregue|confirmad/i);

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 3);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 2);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 1);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 1);
  });

  test('[F-18][Tier 1] exceptional release increments Entregues without changing Solicitados or Pendentes', async ({
    page,
  }) => {
    const s1 = makeSyntheticStudent({
      id: 'stu-f18-x1',
      name: 'Solicitado Um',
      enrollment: '2026-F18-X1',
      descriptors: [],
    });
    const s2 = makeSyntheticStudent({
      id: 'stu-f18-x2',
      name: 'Excepcional Dois',
      enrollment: '2026-F18-X2',
      descriptors: [],
    });
    await seedViaImport(page, {
      data: {
        students: [s1, s2],
        attendances: [makeAttendanceRecord(s1), makeAttendanceRecord(s2)],
        snacks: [
          makeSnackRecord(s1, 'requested'),
          makeSnackRecord(s2, 'not_requested'),
        ],
      },
    });

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-F18-X2',
      'Excepcional Dois',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE).click();
    await assertStatusBannerContains(page, 'refeitorio', /excepcional/i);

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 2);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 1);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 1);
  });

  test('[F-18][Tier 1] combined normal and exceptional deliveries satisfy Kitchen math invariants', async ({
    page,
  }) => {
    const studentsSeed = [1, 2, 3, 4, 5, 6].map((idx) =>
      makeSyntheticStudent({
        id: `stu-f18-inv-${idx}`,
        name: `Invariante ${idx}`,
        enrollment: `2026-INV-${idx}`,
        descriptors: [],
      }),
    );
    const [s1, s2, s3, s4, s5, s6] = studentsSeed;

    await seedViaImport(page, {
      data: {
        students: studentsSeed,
        attendances: [
          makeAttendanceRecord(s1!),
          makeAttendanceRecord(s2!),
          makeAttendanceRecord(s3!),
          makeAttendanceRecord(s4!),
          makeAttendanceRecord(s5!),
        ],
        snacks: [
          makeSnackRecord(s1!, 'delivered'),
          makeSnackRecord(s2!, 'delivered'),
          makeSnackRecord(s3!, 'requested'),
          makeSnackRecord(s4!, 'not_requested'),
          makeSnackRecord(s5!, 'exceptional'),
          makeSnackRecord(s6!, 'exceptional'),
        ],
      },
    });

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 5);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 3);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 4);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 1);

    const solicitados = parseFirstInt(
      await page.getByTestId(TEST_IDS.KPI_SOLICITADOS).innerText(),
    );
    const pendentes = parseFirstInt(
      await page.getByTestId(TEST_IDS.KPI_PENDENTES).innerText(),
    );
    const entregues = parseFirstInt(
      await page.getByTestId(TEST_IDS.KPI_ENTREGUES).innerText(),
    );
    expect(solicitados).toBe(pendentes + 2);
    expect(entregues).toBe(2 + 2);
  });

  test('[F-19][Tier 1] Kitchen defaults date input to local today and displays student details and snack status in roster', async ({
    page,
  }) => {
    const today = localDateString();
    const s1 = makeSyntheticStudent({
      id: 'stu-f19-1a',
      name: 'Karina Solicitado',
      enrollment: '2026-F19-1A',
      className: '4º Ano B',
      descriptors: [],
    });
    const s2 = makeSyntheticStudent({
      id: 'stu-f19-1b',
      name: 'Leonardo SemLanche',
      enrollment: '2026-F19-1B',
      className: '5º Ano C',
      descriptors: [],
    });
    await seedViaImport(page, {
      data: {
        students: [s1, s2],
        attendances: [makeAttendanceRecord(s1), makeAttendanceRecord(s2)],
        snacks: [
          makeSnackRecord(s1, 'requested'),
          makeSnackRecord(s2, 'not_requested'),
        ],
      },
    });

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expect(page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT)).toHaveValue(
      today,
    );

    const roster = page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST);
    await expect(roster).toContainText('Karina Solicitado');
    await expect(roster).toContainText('2026-F19-1A');
    await expect(roster).toContainText('4º Ano B');
    await expect(roster).toContainText(/Solicitado/i);

    await expect(roster).toContainText('Leonardo SemLanche');
    await expect(roster).toContainText('2026-F19-1B');
    await expect(roster).toContainText('5º Ano C');
    await expect(roster).toContainText(/Não solicitado/i);
  });

  test('[F-19][Tier 1] Kitchen shift filter (manha, tarde, integral, todos) isolates KPIs and roster rows', async ({
    page,
  }) => {
    const sM = makeSyntheticStudent({
      id: 'stu-f19-m',
      name: 'Aluno Filtro Manha',
      enrollment: '2026-FM-1',
      shift: 'manha',
      descriptors: [],
    });
    const sT = makeSyntheticStudent({
      id: 'stu-f19-t',
      name: 'Aluno Filtro Tarde',
      enrollment: '2026-FT-1',
      shift: 'tarde',
      descriptors: [],
    });
    const sI = makeSyntheticStudent({
      id: 'stu-f19-i',
      name: 'Aluno Filtro Integral',
      enrollment: '2026-FI-1',
      shift: 'integral',
      descriptors: [],
    });
    await seedViaImport(page, {
      data: {
        students: [sM, sT, sI],
        attendances: [
          makeAttendanceRecord(sM),
          makeAttendanceRecord(sT),
          makeAttendanceRecord(sI),
        ],
        snacks: [
          makeSnackRecord(sM, 'requested'),
          makeSnackRecord(sT, 'delivered'),
          makeSnackRecord(sI, 'not_requested'),
        ],
      },
    });

    await navigateOpenRoute(page, ROUTES.cozinha);
    const shiftFilter = page.getByTestId(TEST_IDS.COZINHA_SHIFT_FILTER);
    const roster = page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST);

    await shiftFilter.selectOption('manha');
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
    await expect(roster).toContainText('Aluno Filtro Manha');
    await expect(roster).not.toContainText('Aluno Filtro Tarde');
    await expect(roster).not.toContainText('Aluno Filtro Integral');

    await shiftFilter.selectOption('tarde');
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 1);
    await expect(roster).toContainText('Aluno Filtro Tarde');
    await expect(roster).not.toContainText('Aluno Filtro Manha');

    await shiftFilter.selectOption('integral');
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 0);
    await expect(roster).toContainText('Aluno Filtro Integral');
    await expect(roster).not.toContainText('Aluno Filtro Tarde');

    await shiftFilter.selectOption('todos');
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 3);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 2);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 1);
    await expect(roster).toContainText('Aluno Filtro Manha');
    await expect(roster).toContainText('Aluno Filtro Tarde');
    await expect(roster).toContainText('Aluno Filtro Integral');
  });

  test('[F-19][Tier 1] Kitchen date input switches cleanly between today and a historical date', async ({
    page,
  }) => {
    const sToday1 = makeSyntheticStudent({
      id: 'stu-f19-td1',
      name: 'Hoje Primeiro',
      enrollment: '2026-TD-1',
      descriptors: [],
    });
    const sToday2 = makeSyntheticStudent({
      id: 'stu-f19-td2',
      name: 'Hoje Segundo',
      enrollment: '2026-TD-2',
      descriptors: [],
    });
    const sHist = makeSyntheticStudent({
      id: 'stu-f19-hist',
      name: 'Historico Outubro',
      enrollment: '2026-HIST-1',
      descriptors: [],
    });
    const historicalDate = '2026-10-15';

    await seedViaImport(page, {
      data: {
        students: [sToday1, sToday2, sHist],
        attendances: [
          makeAttendanceRecord(sToday1),
          makeAttendanceRecord(sToday2),
          makeAttendanceRecord(sHist, { date: historicalDate }),
        ],
        snacks: [
          makeSnackRecord(sToday1, 'requested'),
          makeSnackRecord(sToday2, 'not_requested'),
          makeSnackRecord(sHist, 'delivered', { date: historicalDate }),
        ],
      },
    });

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 2);

    await page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT).fill(historicalDate);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);

    const roster = page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST);
    await expect(roster).toContainText('Historico Outubro');
    await expect(roster).not.toContainText('Hoje Primeiro');
    await expect(roster).not.toContainText('Hoje Segundo');
  });

  test('[F-19][Tier 1] Kitchen roster displays all four SnackStatus labels including Entregue and excepcional', async ({
    page,
  }) => {
    const s1 = makeSyntheticStudent({
      id: 'stu-f19-st1',
      name: 'Status Nao Solicitado',
      enrollment: '2026-ST-1',
      descriptors: [],
    });
    const s2 = makeSyntheticStudent({
      id: 'stu-f19-st2',
      name: 'Status Solicitado',
      enrollment: '2026-ST-2',
      descriptors: [],
    });
    const s3 = makeSyntheticStudent({
      id: 'stu-f19-st3',
      name: 'Status Entregue',
      enrollment: '2026-ST-3',
      descriptors: [],
    });
    const s4 = makeSyntheticStudent({
      id: 'stu-f19-st4',
      name: 'Status Excepcional',
      enrollment: '2026-ST-4',
      descriptors: [],
    });

    await seedViaImport(page, {
      data: {
        students: [s1, s2, s3, s4],
        attendances: [
          makeAttendanceRecord(s1),
          makeAttendanceRecord(s2),
          makeAttendanceRecord(s3),
          makeAttendanceRecord(s4),
        ],
        snacks: [
          makeSnackRecord(s1, 'not_requested'),
          makeSnackRecord(s2, 'requested'),
          makeSnackRecord(s3, 'delivered'),
          makeSnackRecord(s4, 'exceptional'),
        ],
      },
    });

    await navigateOpenRoute(page, ROUTES.cozinha);
    const roster = page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST);
    await expect(roster).toContainText('Status Nao Solicitado');
    await expect(roster).toContainText('Status Solicitado');
    await expect(roster).toContainText('Status Entregue');
    await expect(roster).toContainText('Status Excepcional');
    await expect(roster).toContainText(/Não solicitado/i);
    await expect(roster).toContainText(/Solicitado/i);
    await expect(roster).toContainText(/Entregue/i);
    await expect(roster).toContainText(/excepcional/i);
  });

  test('[F-19][Tier 1] selecting an empty date shows zero KPIs and empty roster without page errors', async ({
    page,
  }) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    const student = makeSyntheticStudent({
      id: 'stu-f19-emp',
      name: 'Presente Hoje',
      enrollment: '2026-EMP-H',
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
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);

    await page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT).fill('2025-01-01');
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 0);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 0);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 0);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 0);
    await expect(page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST)).not.toContainText(
      'Presente Hoje',
    );
    expect(pageErrors).toHaveLength(0);
  });

  test('[F-20][Tier 1] Portaria check-in in Tab B updates Cozinha KPIs and roster in Tab A live without reload', async ({
    page,
    context,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-f20-1',
      name: 'Sync Tab Um',
      enrollment: '2026-F20-1',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [student] } });

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 0);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 0);

    const tabB = await context.newPage();
    try {
      await navigateOpenRoute(tabB, ROUTES.portaria);
      await searchAndSelectStudent(tabB, 'portaria', '2026-F20-1', 'Sync Tab Um');
      await tabB.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

      await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
      await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
      await expectKpi(page, TEST_IDS.KPI_PENDENTES, 1);
      await expect(page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST)).toContainText(
        'Sync Tab Um',
      );
    } finally {
      await tabB.close();
    }
  });

  test('[F-20][Tier 1] Portaria snack intent change in Tab B updates Cozinha forecast in Tab A live without reload', async ({
    page,
    context,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-f20-2',
      name: 'Sync Intent Dois',
      enrollment: '2026-F20-2',
      descriptors: [],
    });
    await seedViaImport(page, {
      data: {
        students: [student],
        attendances: [makeAttendanceRecord(student)],
        snacks: [makeSnackRecord(student, 'not_requested')],
      },
    });

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 0);

    const tabB = await context.newPage();
    try {
      await navigateOpenRoute(tabB, ROUTES.portaria);
      await searchAndSelectStudent(
        tabB,
        'portaria',
        '2026-F20-2',
        'Sync Intent Dois',
      );
      await tabB.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

      await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
      await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
      await expectKpi(page, TEST_IDS.KPI_PENDENTES, 1);
    } finally {
      await tabB.close();
    }
  });

  test('[F-20][Tier 1] Refeitorio normal pickup in Tab B updates Entregues and Pendentes in Tab A live without reload', async ({
    page,
    context,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-f20-3',
      name: 'Sync Pickup Tres',
      enrollment: '2026-F20-3',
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
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 0);

    const tabB = await context.newPage();
    try {
      await navigateOpenRoute(tabB, ROUTES.refeitorio);
      await searchAndSelectStudent(
        tabB,
        'refeitorio',
        '2026-F20-3',
        'Sync Pickup Tres',
      );
      await tabB.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();

      await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 1);
      await expectKpi(page, TEST_IDS.KPI_PENDENTES, 0);
    } finally {
      await tabB.close();
    }
  });

  test('[F-20][Tier 1] Refeitorio exceptional release in Tab B updates Entregues and roster in Tab A live without reload', async ({
    page,
    context,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-f20-4',
      name: 'Sync Excep Quatro',
      enrollment: '2026-F20-4',
      descriptors: [],
    });
    await seedViaImport(page, {
      data: {
        students: [student],
        attendances: [makeAttendanceRecord(student)],
        snacks: [makeSnackRecord(student, 'not_requested')],
      },
    });

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 0);

    const tabB = await context.newPage();
    try {
      await navigateOpenRoute(tabB, ROUTES.refeitorio);
      await searchAndSelectStudent(
        tabB,
        'refeitorio',
        '2026-F20-4',
        'Sync Excep Quatro',
      );
      await tabB.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE).click();

      await expectKpi(page, TEST_IDS.KPI_ENTREGUES, 1);
      await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 0);
      await expect(page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST)).toContainText(
        /excepcional/i,
      );
    } finally {
      await tabB.close();
    }
  });

  test('[F-20][Tier 1] same-tab SPA navigation from Portaria to Cozinha reflects newly recorded check-in immediately', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-f20-5',
      name: 'SPA Direto Cinco',
      enrollment: '2026-F20-5',
      descriptors: [],
    });
    await seedViaImport(page, { data: { students: [student] } });

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-F20-5',
      'SPA Direto Cinco',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
    await assertStatusBannerContains(page, 'portaria', /spa direto cinco/i);

    await page.getByTestId(TEST_IDS.NAV_COZINHA).click();
    await expect(page).toHaveURL(/\/cozinha$/);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
    await expect(page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST)).toContainText(
      'SPA Direto Cinco',
    );
  });
});
