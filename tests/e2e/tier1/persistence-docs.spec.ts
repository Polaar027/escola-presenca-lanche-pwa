import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import {
  FIXTURE_PATHS,
  euclideanDistance,
  makeBackupPayloadV1,
  makeSyntheticDescriptor,
  makeSyntheticStudent,
  type AppSettings,
  type AttendanceRecord,
  type SnackRecord,
  type Student,
} from '../fixtures/backup-fixtures';
import { launchCameraContext } from '../helpers/camera-context';
import {
  IDB_NAME,
  clearIndexedDb,
  exportBackupViaUi,
  importBackupViaUi,
  readIndexedDbSnapshot,
} from '../helpers/idb-backup';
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

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = fs.existsSync(path.resolve(process.cwd(), 'package.json'))
  ? path.resolve(process.cwd())
  : path.resolve(THIS_DIR, '..', '..', '..');

function getSaoPauloDate(offsetDays = 0): string {
  const target = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(target);
}

function runProjectCmd(command: string, args: string[]) {
  if (process.platform === 'win32') {
    const cmdTool = command.endsWith('.cmd') ? command : `${command}.cmd`;
    return spawnSync('cmd.exe', ['/c', cmdTool, ...args], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
    });
  }
  return spawnSync(command, args, {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
  });
}

function walkFiles(dirPath: string, predicate: (filePath: string) => boolean): string[] {
  if (!fs.existsSync(dirPath)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') {
      continue;
    }
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath, predicate));
    } else if (predicate(fullPath)) {
      results.push(fullPath);
    }
  }
  return results;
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

test.describe('Persistence, Backup & Context Docs — Tier 1 (F-26..F-32)', () => {
  // ---------------------------------------------------------------------------
  // F-26: Local IndexedDB Persistence (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-26][Tier 1] IndexedDB database escola_presenca_lanche_db v1 creates all 4 stores and unique indexes', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Alice Index',
      enrollment: '2026-F26-IDX',
      className: '5º Ano A',
      shift: 'manha',
    });

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-F26-IDX', 'Alice Index');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
    await expect
      .poll(
        async () => ((await readIndexedDbSnapshot(page)).stores.snacks ?? []).length,
      )
      .toBe(1);

    const snapshot = await readIndexedDbSnapshot(page);
    expect(snapshot.exists).toBe(true);
    expect(snapshot.name).toBe(IDB_NAME);
    expect(snapshot.version).toBe(1);
    expect(Object.keys(snapshot.stores).sort()).toEqual([
      'attendances',
      'settings',
      'snacks',
      'students',
    ]);

    const indexMeta = await page.evaluate(async (dbName) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(dbName);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        const tx = db.transaction(['students', 'attendances', 'snacks'], 'readonly');
        const readStoreIndexes = (name: string) => {
          const store = tx.objectStore(name);
          return Array.from(store.indexNames).map((idxName) => {
            const idx = store.index(idxName);
            return {
              name: idx.name,
              keyPath: idx.keyPath,
              unique: idx.unique,
            };
          });
        };
        return {
          students: readStoreIndexes('students'),
          attendances: readStoreIndexes('attendances'),
          snacks: readStoreIndexes('snacks'),
        };
      } finally {
        db.close();
      }
    }, IDB_NAME);

    expect(indexMeta.students).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'by_enrollmentNormalized',
          keyPath: 'enrollmentNormalized',
          unique: true,
        }),
      ]),
    );
    expect(indexMeta.attendances).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'by_unique_entry',
          keyPath: ['studentId', 'date', 'shift'],
          unique: true,
        }),
      ]),
    );
    expect(indexMeta.snacks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'by_unique_snack',
          keyPath: ['studentId', 'date', 'shift'],
          unique: true,
        }),
      ]),
    );
  });

  test('[F-26][Tier 1] Student records and descriptors survive full browser reload', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Beatriz Biometria',
      enrollment: '2026-F26-BIO',
      className: '6º Ano A',
      shift: 'manha',
      photoPath: FIXTURE_PATHS.FACE_A_PNG,
    });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await navigateOpenRoute(page, ROUTES.alunos);
    await expect(page.getByTestId(TEST_IDS.ALUNOS_LIST)).toContainText(
      'Beatriz Biometria',
    );

    const snapshot = await readIndexedDbSnapshot(page);
    const students = (snapshot.stores.students ?? []) as Student[];
    expect(students).toHaveLength(1);
    expect(students[0]!.descriptors.length).toBeGreaterThanOrEqual(1);
    expect(students[0]!.descriptors[0]).toHaveLength(128);
  });

  test('[F-26][Tier 1] Attendance and Snack records survive reload across Portaria, Cozinha, and Refeitório', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Caio Persistencia',
      enrollment: '2026-F26-ATT',
      className: '7º Ano A',
      shift: 'manha',
    });

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-F26-ATT',
      'Caio Persistencia',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
    await expect
      .poll(
        async () => ((await readIndexedDbSnapshot(page)).stores.snacks ?? []).length,
      )
      .toBe(1);

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-F26-ATT',
      'Caio Persistencia',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
    await expect
      .poll(
        async () =>
          ((await readIndexedDbSnapshot(page)).stores.snacks as SnackRecord[])[0]
            ?.status,
      )
      .toBe('delivered');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await navigateOpenRoute(page, ROUTES.cozinha);
    expect(await readKpiNumber(page, TEST_IDS.KPI_PRESENTES)).toBe(1);
    expect(await readKpiNumber(page, TEST_IDS.KPI_SOLICITADOS)).toBe(1);
    expect(await readKpiNumber(page, TEST_IDS.KPI_ENTREGUES)).toBe(1);
    expect(await readKpiNumber(page, TEST_IDS.KPI_PENDENTES)).toBe(0);
    await expect(page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST)).toContainText(
      'Caio Persistencia',
    );
  });

  test('[F-26][Tier 1] AppSettings (matchThreshold) saved on /dados persists in IDB across reload', async ({
    page,
  }) => {
    await resetAppState(page);
    await navigateOpenRoute(page, ROUTES.dados);
    await page.getByTestId(TEST_IDS.DADOS_THRESHOLD_INPUT).fill('0.42');
    await page.getByTestId(TEST_IDS.DADOS_SAVE_SETTINGS).click();

    await expect
      .poll(async () => {
        const snap = await readIndexedDbSnapshot(page);
        const settings = (snap.stores.settings ?? []) as AppSettings[];
        return settings[0]?.matchThreshold;
      })
      .toBe(0.42);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId(TEST_IDS.DADOS_THRESHOLD_INPUT)).toHaveValue(
      /0\.42/,
    );
  });

  test('[F-26][Tier 1] Full persistence works offline with zero external network requests', async ({}) => {
    const handle = await launchOfflineReadyContext(undefined, {
      goOffline: true,
      waitForModelsCached: true,
    });
    try {
      const { page } = handle;
      const audit = attachExternalNetworkAudit(page);
      try {
        await createStudentViaUi(page, {
          name: 'Diana Offline IDB',
          enrollment: '2026-F26-OFF',
          className: '4º Ano A',
          shift: 'tarde',
        });

        await navigateOpenRoute(page, ROUTES.portaria);
        await searchAndSelectStudent(
          page,
          'portaria',
          '2026-F26-OFF',
          'Diana Offline IDB',
        );
        await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

        await navigateOpenRoute(page, ROUTES.refeitorio);
        await searchAndSelectStudent(
          page,
          'refeitorio',
          '2026-F26-OFF',
          'Diana Offline IDB',
        );
        await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
        await expect
          .poll(
            async () =>
              (
                (await readIndexedDbSnapshot(page)).stores.snacks as SnackRecord[]
              )[0]?.status,
          )
          .toBe('delivered');

        await page.reload({ waitUntil: 'domcontentloaded' });
        const snap = await readIndexedDbSnapshot(page);
        expect((snap.stores.students ?? [])).toHaveLength(1);
        expect((snap.stores.attendances ?? [])).toHaveLength(1);
        expect((snap.stores.snacks ?? [])).toHaveLength(1);
        audit.assertZeroExternalRequests();
      } finally {
        audit.detach();
      }
    } finally {
      await handle.cleanup();
    }
  });

  // ---------------------------------------------------------------------------
  // F-27: Full JSON Export (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-27][Tier 1] Export BackupPayloadV1 schema envelope and filename', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Joana Export',
      enrollment: '2026-F27-01',
      className: '5º Ano A',
      shift: 'manha',
    });

    const exported = await exportBackupViaUi(page);
    expect(exported.filename).toMatch(/\.json$/i);
    expect(exported.payload.app).toBe('escola-presenca-lanche-pwa');
    expect(exported.payload.schemaVersion).toBe(1);
    expect(Number.isNaN(Date.parse(exported.payload.exportedAt))).toBe(false);
    expect(Array.isArray(exported.payload.data.students)).toBe(true);
    expect(Array.isArray(exported.payload.data.attendances)).toBe(true);
    expect(Array.isArray(exported.payload.data.snacks)).toBe(true);
    expect(Array.isArray(exported.payload.data.settings)).toBe(true);
    expect(exported.payload.data.students).toHaveLength(1);
  });

  test('[F-27][Tier 1] Exported facial descriptors serialize strictly as number[][] (never object maps)', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Lucas Descritor',
      enrollment: '2026-F27-DESC',
      className: '6º Ano A',
      shift: 'manha',
      photoPath: FIXTURE_PATHS.FACE_A_PNG,
    });

    const exported = await exportBackupViaUi(page);
    const student = exported.payload.data.students[0]!;
    expect(Array.isArray(student.descriptors)).toBe(true);
    expect(student.descriptors.length).toBeGreaterThanOrEqual(1);
    for (const vec of student.descriptors) {
      expect(Array.isArray(vec)).toBe(true);
      expect(vec).toHaveLength(128);
      expect(vec.every((n) => typeof n === 'number' && Number.isFinite(n))).toBe(
        true,
      );
    }
  });

  test('[F-27][Tier 1] Export includes attendances and both normal and exceptional snacks with timestamps', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Aluno Normal Exp',
      enrollment: '2026-F27-N',
      className: '7º Ano A',
      shift: 'manha',
    });
    await createStudentViaUi(page, {
      name: 'Aluno Excepcional Exp',
      enrollment: '2026-F27-E',
      className: '7º Ano A',
      shift: 'manha',
    });

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-F27-N', 'Aluno Normal Exp');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
    await expect
      .poll(
        async () => ((await readIndexedDbSnapshot(page)).stores.snacks ?? []).length,
      )
      .toBe(1);

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-F27-N',
      'Aluno Normal Exp',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-F27-E',
      'Aluno Excepcional Exp',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_EXCEPTIONAL_RELEASE).click();

    await expect
      .poll(
        async () =>
          (
            (await readIndexedDbSnapshot(page)).stores.snacks as SnackRecord[]
          ).filter((s) => s.deliveredAt).length,
      )
      .toBe(2);

    const exported = await exportBackupViaUi(page);
    expect(exported.payload.data.attendances).toHaveLength(1);
    expect(exported.payload.data.snacks).toHaveLength(2);

    const normalSnack = exported.payload.data.snacks.find(
      (s) => s.studentEnrollmentSnapshot === '2026-F27-N',
    )!;
    const excSnack = exported.payload.data.snacks.find(
      (s) => s.studentEnrollmentSnapshot === '2026-F27-E',
    )!;

    expect(normalSnack.status).toBe('delivered');
    expect(normalSnack.isExceptional).toBe(false);
    expect(typeof normalSnack.deliveredAt).toBe('string');

    expect(excSnack.status).toBe('exceptional');
    expect(excSnack.isExceptional).toBe(true);
    expect(typeof excSnack.deliveredAt).toBe('string');
  });

  test('[F-27][Tier 1] Export includes settings array reflecting updated matchThreshold', async ({
    page,
  }) => {
    await resetAppState(page);
    await navigateOpenRoute(page, ROUTES.dados);
    await page.getByTestId(TEST_IDS.DADOS_THRESHOLD_INPUT).fill('0.62');
    await page.getByTestId(TEST_IDS.DADOS_SAVE_SETTINGS).click();
    await expect
      .poll(async () => {
        const snap = await readIndexedDbSnapshot(page);
        return ((snap.stores.settings ?? []) as AppSettings[])[0]?.matchThreshold;
      })
      .toBe(0.62);

    const exported = await exportBackupViaUi(page);
    expect(Array.isArray(exported.payload.data.settings)).toBe(true);
    expect(exported.payload.data.settings.length).toBeGreaterThanOrEqual(1);
    expect(exported.payload.data.settings[0]!.key).toBe('app_settings');
    expect(exported.payload.data.settings[0]!.matchThreshold).toBe(0.62);
  });

  test('[F-27][Tier 1] Export works completely offline via Blob download with zero external requests', async ({}) => {
    const handle = await launchOfflineReadyContext(undefined, {
      goOffline: true,
      waitForModelsCached: true,
    });
    try {
      const { page } = handle;
      const audit = attachExternalNetworkAudit(page);
      try {
        await createStudentViaUi(page, {
          name: 'Export Offline',
          enrollment: '2026-F27-OFF',
          className: '1º Ano A',
          shift: 'manha',
        });

        const exported = await exportBackupViaUi(page);
        expect(exported.payload.app).toBe('escola-presenca-lanche-pwa');
        expect(exported.payload.data.students).toHaveLength(1);
        audit.assertZeroExternalRequests();
      } finally {
        audit.detach();
      }
    } finally {
      await handle.cleanup();
    }
  });

  // ---------------------------------------------------------------------------
  // F-28: Validated JSON Import (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-28][Tier 1] Replace mode clears old state and restores imported students, attendances, snacks, and settings', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Aluno Antigo',
      enrollment: '2026-OLD-01',
      className: '1º Ano A',
      shift: 'manha',
    });

    const today = getSaoPauloDate();
    const newStudent = makeSyntheticStudent({
      id: 'stu-f28-new',
      name: 'Aluno Restaurado',
      enrollment: '2026-NEW-01',
      shift: 'tarde',
    });
    const att: AttendanceRecord = {
      id: 'att-f28-new',
      studentId: newStudent.id,
      studentNameSnapshot: newStudent.name,
      studentEnrollmentSnapshot: newStudent.enrollment,
      studentClassSnapshot: newStudent.className,
      studentShiftSnapshot: newStudent.shift,
      date: today,
      shift: 'tarde',
      checkedInAt: '2026-11-17T13:00:00.000Z',
      method: 'manual',
    };
    const snk: SnackRecord = {
      id: 'snk-f28-new',
      studentId: newStudent.id,
      studentNameSnapshot: newStudent.name,
      studentEnrollmentSnapshot: newStudent.enrollment,
      studentClassSnapshot: newStudent.className,
      studentShiftSnapshot: newStudent.shift,
      date: today,
      shift: 'tarde',
      status: 'delivered',
      requestedAt: '2026-11-17T13:00:00.000Z',
      deliveredAt: '2026-11-17T15:00:00.000Z',
      deliveryMethod: 'manual',
      isExceptional: false,
      updatedAt: '2026-11-17T15:00:00.000Z',
    };

    const payload = makeBackupPayloadV1({
      data: {
        students: [newStudent],
        attendances: [att],
        snacks: [snk],
        settings: { matchThreshold: 0.48 },
      },
    });
    await importBackupViaUi(page, payload, 'replace');

    await expect
      .poll(async () => {
        const snap = await readIndexedDbSnapshot(page);
        const students = (snap.stores.students ?? []) as Student[];
        return students.map((s) => s.enrollment);
      })
      .toEqual(['2026-NEW-01']);

    await page.reload({ waitUntil: 'domcontentloaded' });
    const snap = await readIndexedDbSnapshot(page);
    expect((snap.stores.attendances ?? [])).toHaveLength(1);
    expect((snap.stores.snacks ?? [])).toHaveLength(1);
    expect(((snap.stores.settings ?? []) as AppSettings[])[0]?.matchThreshold).toBe(
      0.48,
    );
  });

  test('[F-28][Tier 1] Merge mode adds new students, attendances, and snacks without overwriting unrelated data', async ({
    page,
  }) => {
    await resetAppState(page);
    const today = getSaoPauloDate();

    const studentA = makeSyntheticStudent({
      id: 'stu-f28-a',
      name: 'Aluno A Existente',
      enrollment: '2026-F28-A',
      shift: 'manha',
      descriptors: [],
    });
    const attA: AttendanceRecord = {
      id: 'att-f28-a',
      studentId: studentA.id,
      studentNameSnapshot: studentA.name,
      studentEnrollmentSnapshot: studentA.enrollment,
      studentClassSnapshot: studentA.className,
      studentShiftSnapshot: studentA.shift,
      date: today,
      shift: 'manha',
      checkedInAt: '2026-11-17T08:00:00.000Z',
      method: 'manual',
    };
    const snkA: SnackRecord = {
      id: 'snk-f28-a',
      studentId: studentA.id,
      studentNameSnapshot: studentA.name,
      studentEnrollmentSnapshot: studentA.enrollment,
      studentClassSnapshot: studentA.className,
      studentShiftSnapshot: studentA.shift,
      date: today,
      shift: 'manha',
      status: 'requested',
      requestedAt: '2026-11-17T08:00:00.000Z',
      isExceptional: false,
      updatedAt: '2026-11-17T08:00:00.000Z',
    };
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({
        data: { students: [studentA], attendances: [attA], snacks: [snkA] },
      }),
      'replace',
    );
    await expect
      .poll(async () => ((await readIndexedDbSnapshot(page)).stores.students ?? []).length)
      .toBe(1);

    const studentB = makeSyntheticStudent({
      id: 'stu-f28-b',
      name: 'Aluno B Mesclado',
      enrollment: '2026-F28-B',
      shift: 'manha',
      descriptors: [],
    });
    const attB: AttendanceRecord = {
      id: 'att-f28-b',
      studentId: studentB.id,
      studentNameSnapshot: studentB.name,
      studentEnrollmentSnapshot: studentB.enrollment,
      studentClassSnapshot: studentB.className,
      studentShiftSnapshot: studentB.shift,
      date: today,
      shift: 'manha',
      checkedInAt: '2026-11-17T08:10:00.000Z',
      method: 'manual',
    };
    const snkB: SnackRecord = {
      id: 'snk-f28-b',
      studentId: studentB.id,
      studentNameSnapshot: studentB.name,
      studentEnrollmentSnapshot: studentB.enrollment,
      studentClassSnapshot: studentB.className,
      studentShiftSnapshot: studentB.shift,
      date: today,
      shift: 'manha',
      status: 'delivered',
      requestedAt: '2026-11-17T08:10:00.000Z',
      deliveredAt: '2026-11-17T10:15:00.000Z',
      deliveryMethod: 'manual',
      isExceptional: false,
      updatedAt: '2026-11-17T10:15:00.000Z',
    };
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({
        data: { students: [studentB], attendances: [attB], snacks: [snkB] },
      }),
      'merge',
    );

    await expect
      .poll(async () => ((await readIndexedDbSnapshot(page)).stores.students ?? []).length)
      .toBe(2);

    await navigateOpenRoute(page, ROUTES.cozinha);
    expect(await readKpiNumber(page, TEST_IDS.KPI_PRESENTES)).toBe(2);
    expect(await readKpiNumber(page, TEST_IDS.KPI_ENTREGUES)).toBe(1);
    expect(await readKpiNumber(page, TEST_IDS.KPI_PENDENTES)).toBe(1);
  });

  test('[F-28][Tier 1] Merge mode deduplicates identical re-import and matching enrollmentNormalized', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Aluno Dedupe',
      enrollment: '2026-DEDUP-01',
      className: '5º Ano A',
      shift: 'manha',
    });
    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-DEDUP-01', 'Aluno Dedupe');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
    await expect
      .poll(async () => ((await readIndexedDbSnapshot(page)).stores.snacks ?? []).length)
      .toBe(1);

    const exported = await exportBackupViaUi(page);
    await importBackupViaUi(page, exported.payload, 'merge');

    const clonedSameEnrollment = structuredClone(exported.payload);
    clonedSameEnrollment.data.students[0]!.id = 'different-id-same-enrollment';
    clonedSameEnrollment.data.students[0]!.enrollment = ' 2026-dedup-01 ';
    clonedSameEnrollment.data.attendances[0]!.id = 'att-different-id';
    clonedSameEnrollment.data.attendances[0]!.studentId =
      'different-id-same-enrollment';
    clonedSameEnrollment.data.snacks[0]!.id = 'snk-different-id';
    clonedSameEnrollment.data.snacks[0]!.studentId = 'different-id-same-enrollment';

    await importBackupViaUi(page, clonedSameEnrollment, 'merge');

    // Wait briefly for merge transaction to settle and confirm zero duplicates
    await expect
      .poll(async () => ((await readIndexedDbSnapshot(page)).stores.students ?? []).length)
      .toBe(1);
    const snap = await readIndexedDbSnapshot(page);
    expect((snap.stores.students ?? [])).toHaveLength(1);
    expect((snap.stores.attendances ?? [])).toHaveLength(1);
    expect((snap.stores.snacks ?? [])).toHaveLength(1);
  });

  test('[F-28][Tier 1] Merge mode snack precedence upgrades not_requested -> requested -> delivered', async ({
    page,
  }) => {
    await resetAppState(page);
    const today = getSaoPauloDate();
    const student = makeSyntheticStudent({
      id: 'stu-f28-upg',
      name: 'Aluno Upgrade',
      enrollment: '2026-F28-UPG',
      shift: 'manha',
      descriptors: [],
    });

    const baseSnack = (status: SnackRecord['status']): SnackRecord => ({
      id: 'snk-f28-upg',
      studentId: student.id,
      studentNameSnapshot: student.name,
      studentEnrollmentSnapshot: student.enrollment,
      studentClassSnapshot: student.className,
      studentShiftSnapshot: student.shift,
      date: today,
      shift: 'manha',
      status,
      ...(status === 'requested' || status === 'delivered'
        ? { requestedAt: '2026-11-17T08:00:00.000Z' }
        : {}),
      ...(status === 'delivered'
        ? {
            deliveredAt: '2026-11-17T10:00:00.000Z',
            deliveryMethod: 'manual' as const,
          }
        : {}),
      isExceptional: false,
      updatedAt: '2026-11-17T10:00:00.000Z',
    });

    await importBackupViaUi(
      page,
      makeBackupPayloadV1({
        data: { students: [student], snacks: [baseSnack('not_requested')] },
      }),
      'replace',
    );
    await expect
      .poll(
        async () =>
          ((await readIndexedDbSnapshot(page)).stores.snacks as SnackRecord[])[0]
            ?.status,
      )
      .toBe('not_requested');

    await importBackupViaUi(
      page,
      makeBackupPayloadV1({
        data: { students: [student], snacks: [baseSnack('requested')] },
      }),
      'merge',
    );
    await expect
      .poll(
        async () =>
          ((await readIndexedDbSnapshot(page)).stores.snacks as SnackRecord[])[0]
            ?.status,
      )
      .toBe('requested');

    await importBackupViaUi(
      page,
      makeBackupPayloadV1({
        data: { students: [student], snacks: [baseSnack('delivered')] },
      }),
      'merge',
    );
    await expect
      .poll(
        async () =>
          ((await readIndexedDbSnapshot(page)).stores.snacks as SnackRecord[])[0]
            ?.status,
      )
      .toBe('delivered');

    const snacks = (await readIndexedDbSnapshot(page)).stores.snacks as SnackRecord[];
    expect(snacks).toHaveLength(1);
  });

  test('[F-28][Tier 1] Merge mode never downgrades delivered or exceptional snack and preserves biometric recognition', async ({}) => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      const { page } = handle;
      await resetAppState(page);
      const today = getSaoPauloDate();

      await createStudentViaUi(page, {
        name: 'Bianca Backup Face',
        enrollment: '2026-F28-FACE',
        className: '8º Ano A',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });
      const exportedFace = await exportBackupViaUi(page);
      const enrolledStudent = exportedFace.payload.data.students[0]!;

      const deliveredSnack: SnackRecord = {
        id: 'snk-f28-keep-del',
        studentId: enrolledStudent.id,
        studentNameSnapshot: enrolledStudent.name,
        studentEnrollmentSnapshot: enrolledStudent.enrollment,
        studentClassSnapshot: enrolledStudent.className,
        studentShiftSnapshot: enrolledStudent.shift,
        date: today,
        shift: 'manha',
        status: 'delivered',
        requestedAt: '2026-11-17T08:00:00.000Z',
        deliveredAt: '2026-11-17T10:05:00.000Z',
        deliveryMethod: 'face',
        isExceptional: false,
        updatedAt: '2026-11-17T10:05:00.000Z',
      };

      const excStudent = makeSyntheticStudent({
        id: 'stu-f28-exc',
        name: 'Aluno Exc Imutavel',
        enrollment: '2026-F28-EXC',
        shift: 'tarde',
        descriptors: [],
      });
      const excSnack: SnackRecord = {
        id: 'snk-f28-keep-exc',
        studentId: excStudent.id,
        studentNameSnapshot: excStudent.name,
        studentEnrollmentSnapshot: excStudent.enrollment,
        studentClassSnapshot: excStudent.className,
        studentShiftSnapshot: excStudent.shift,
        date: today,
        shift: 'tarde',
        status: 'exceptional',
        deliveredAt: '2026-11-17T15:05:00.000Z',
        deliveryMethod: 'manual',
        isExceptional: true,
        updatedAt: '2026-11-17T15:05:00.000Z',
      };

      await clearIndexedDb(page);
      await page.reload({ waitUntil: 'domcontentloaded' });

      await importBackupViaUi(
        page,
        makeBackupPayloadV1({
          data: {
            students: [enrolledStudent, excStudent],
            snacks: [deliveredSnack, excSnack],
          },
        }),
        'replace',
      );
      await expect
        .poll(async () => ((await readIndexedDbSnapshot(page)).stores.snacks ?? []).length)
        .toBe(2);

      // Attempt downgrade via merge
      await importBackupViaUi(
        page,
        makeBackupPayloadV1({
          data: {
            students: [enrolledStudent, excStudent],
            snacks: [
              {
                ...deliveredSnack,
                id: 'snk-downgrade-1',
                status: 'requested',
                deliveredAt: undefined,
              },
              {
                ...excSnack,
                id: 'snk-downgrade-2',
                status: 'not_requested',
                isExceptional: false,
                deliveredAt: undefined,
              },
            ],
          },
        }),
        'merge',
      );

      const snacks = (await readIndexedDbSnapshot(page)).stores.snacks as SnackRecord[];
      expect(snacks).toHaveLength(2);
      expect(snacks.find((s) => s.studentId === enrolledStudent.id)?.status).toBe(
        'delivered',
      );
      expect(snacks.find((s) => s.studentId === excStudent.id)?.status).toBe(
        'exceptional',
      );

      // Verify biometric recognition still works for imported student on Portaria
      await navigateOpenRoute(page, ROUTES.portaria);
      await expect(page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES)).toBeEnabled({
        timeout: 25_000,
      });
    } finally {
      await handle.cleanup();
    }
  });

  // ---------------------------------------------------------------------------
  // F-29: CLAUDE.md (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-29][Tier 1] CLAUDE.md exists, is non-empty, and documents the actual tech stack from package.json', async () => {
    const claudePath = path.join(PROJECT_ROOT, 'CLAUDE.md');
    expect(fs.existsSync(claudePath)).toBe(true);
    const content = fs.readFileSync(claudePath, 'utf8');
    expect(content.trim().length).toBeGreaterThan(200);

    const pkg = JSON.parse(
      fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'),
    ) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(allDeps).toHaveProperty('react');
    expect(allDeps).toHaveProperty('typescript');
    expect(allDeps).toHaveProperty('vite');
    expect(allDeps).toHaveProperty('@vladmandic/face-api');
    expect(allDeps).toHaveProperty('idb');
    expect(allDeps).toHaveProperty('vitest');
    expect(allDeps).toHaveProperty('@playwright/test');
    expect(allDeps).toHaveProperty('vite-plugin-pwa');

    expect(content).toMatch(/React/i);
    expect(content).toMatch(/TypeScript/i);
    expect(content).toMatch(/Vite/i);
    expect(content).toMatch(/Tailwind/i);
    expect(content).toMatch(/face-api/i);
    expect(content).toMatch(/IndexedDB/i);
    expect(content).toMatch(/Vitest/i);
    expect(content).toMatch(/Playwright/i);
    expect(content).toMatch(/Netlify/i);
  });

  test('[F-29][Tier 1] CLAUDE.md documents actual verification commands matching package.json scripts', async () => {
    const content = fs.readFileSync(path.join(PROJECT_ROOT, 'CLAUDE.md'), 'utf8');
    const pkg = JSON.parse(
      fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };

    expect(pkg.scripts).toHaveProperty('build');
    expect(pkg.scripts).toHaveProperty('typecheck');
    expect(pkg.scripts).toHaveProperty('test');
    expect(pkg.scripts).toHaveProperty('verify:build');
    expect(pkg.scripts).toHaveProperty('test:e2e');

    expect(content).toMatch(/run build/);
    expect(content).toMatch(/typecheck|tsc --noEmit/);
    expect(content).toMatch(/npm(?:\.cmd)?\s+test|vitest/);
    expect(content).toMatch(/verify:build/);
    expect(content).toMatch(/playwright|test:e2e/);
  });

  test('[F-29][Tier 1] CLAUDE.md documents Windows npm.cmd / npx.cmd execution rule', async () => {
    const content = fs.readFileSync(path.join(PROJECT_ROOT, 'CLAUDE.md'), 'utf8');
    expect(content).toContain('npm.cmd');
    expect(content).toContain('npx.cmd');
  });

  test('[F-29][Tier 1] CLAUDE.md documents core project invariants (local date, offline AI, open access, IDB + JSON backup)', async () => {
    const content = fs.readFileSync(path.join(PROJECT_ROOT, 'CLAUDE.md'), 'utf8');
    expect(content).toMatch(/YYYY-MM-DD|data local|toISOString/i);
    expect(content).toMatch(/\/models|offline/i);
    expect(content).toMatch(/login|PIN|aberto/i);
    expect(content).toMatch(/IndexedDB/i);
    expect(content).toMatch(/backup|JSON/i);
  });

  test('[F-29][Tier 1] CLAUDE.md cross-references docs/SPEC.md and docs/PROJECT_MAP.md and both exist on disk', async () => {
    const content = fs.readFileSync(path.join(PROJECT_ROOT, 'CLAUDE.md'), 'utf8');
    expect(content).toContain('docs/SPEC.md');
    expect(content).toContain('docs/PROJECT_MAP.md');
    expect(fs.existsSync(path.join(PROJECT_ROOT, 'docs', 'SPEC.md'))).toBe(true);
    expect(fs.existsSync(path.join(PROJECT_ROOT, 'docs', 'PROJECT_MAP.md'))).toBe(
      true,
    );
  });

  // ---------------------------------------------------------------------------
  // F-30: docs/SPEC.md (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-30][Tier 1] docs/SPEC.md exists and documents all 5 open routes from src/App.tsx', async () => {
    const specPath = path.join(PROJECT_ROOT, 'docs', 'SPEC.md');
    expect(fs.existsSync(specPath)).toBe(true);
    const spec = fs.readFileSync(specPath, 'utf8');
    expect(spec.trim().length).toBeGreaterThan(300);

    const appTsx = fs.readFileSync(path.join(PROJECT_ROOT, 'src', 'App.tsx'), 'utf8');
    const routeMatches = [...appTsx.matchAll(/path="(\/[a-z]+)"/g)].map(
      (m) => m[1]!,
    );
    expect(routeMatches).toEqual(
      expect.arrayContaining([
        '/portaria',
        '/refeitorio',
        '/cozinha',
        '/alunos',
        '/dados',
      ]),
    );

    for (const route of routeMatches) {
      expect(spec).toContain(route);
    }
    expect(spec).toMatch(/login|PIN/i);
  });

  test('[F-30][Tier 1] docs/SPEC.md documents domain entities and enums matching src/domain/types.ts', async () => {
    const spec = fs.readFileSync(path.join(PROJECT_ROOT, 'docs', 'SPEC.md'), 'utf8');
    const typesSrc = fs.readFileSync(
      path.join(PROJECT_ROOT, 'src', 'domain', 'types.ts'),
      'utf8',
    );

    for (const entity of [
      'Student',
      'AttendanceRecord',
      'SnackRecord',
      'AppSettings',
      'BackupPayloadV1',
    ]) {
      expect(typesSrc).toContain(`interface ${entity}`);
      expect(spec).toContain(entity);
    }
    for (const shift of ['manha', 'tarde', 'integral']) {
      expect(typesSrc).toContain(`'${shift}'`);
      expect(spec).toContain(shift);
    }
    for (const snackStatus of [
      'not_requested',
      'requested',
      'delivered',
      'exceptional',
    ]) {
      expect(typesSrc).toContain(`'${snackStatus}'`);
      expect(spec).toContain(snackStatus);
    }
    expect(spec).toContain('face');
    expect(spec).toContain('manual');
  });

  test('[F-30][Tier 1] docs/SPEC.md documents deterministic shift resolution and local YYYY-MM-DD date rules', async () => {
    const spec = fs.readFileSync(path.join(PROJECT_ROOT, 'docs', 'SPEC.md'), 'utf8');
    expect(spec).toContain('auto');
    expect(spec).toContain('integral');
    expect(spec).toMatch(/YYYY-MM-DD/);
    expect(spec).toMatch(/toISOString|local/i);
    expect(spec).toMatch(/fallback|excepcional|cross/i);
  });

  test('[F-30][Tier 1] docs/SPEC.md documents snack state machine, duplicate blocks, exceptional release, and Kitchen KPI formulas', async () => {
    const spec = fs.readFileSync(path.join(PROJECT_ROOT, 'docs', 'SPEC.md'), 'utf8');
    expect(spec).toMatch(/requestedForecastCount|Previs[ãa]o/i);
    expect(spec).toMatch(/deliveredTotalCount|Entregues/i);
    expect(spec).toMatch(/pendingCount|Pendentes/i);
    expect(spec).toMatch(/Liberar Excepcionalmente|exceptional/i);
    expect(spec).toMatch(/duplic|bloque/i);
  });

  test('[F-30][Tier 1] docs/SPEC.md documents BackupPayloadV1 schema and replace/merge import modes', async () => {
    const spec = fs.readFileSync(path.join(PROJECT_ROOT, 'docs', 'SPEC.md'), 'utf8');
    expect(spec).toContain('escola-presenca-lanche-pwa');
    expect(spec).toContain('schemaVersion');
    expect(spec).toContain('number[][]');
    expect(spec).toContain('replace');
    expect(spec).toContain('merge');
  });

  // ---------------------------------------------------------------------------
  // F-31: docs/PROJECT_MAP.md (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-31][Tier 1] docs/PROJECT_MAP.md exists and documents all actual top-level code/test/config directories', async () => {
    const mapPath = path.join(PROJECT_ROOT, 'docs', 'PROJECT_MAP.md');
    expect(fs.existsSync(mapPath)).toBe(true);
    const mapContent = fs.readFileSync(mapPath, 'utf8');
    expect(mapContent.trim().length).toBeGreaterThan(300);

    for (const relDir of [
      'src/domain',
      'src/storage',
      'src/services',
      'src/components',
      'src/pages',
      'src/test',
      'scripts',
      'public',
      'tests/e2e',
    ]) {
      expect(fs.existsSync(path.join(PROJECT_ROOT, relDir))).toBe(true);
      expect(mapContent).toContain(relDir);
    }
  });

  test('[F-31][Tier 1] docs/PROJECT_MAP.md maps all implemented TypeScript source modules in src/', async () => {
    const mapContent = fs.readFileSync(
      path.join(PROJECT_ROOT, 'docs', 'PROJECT_MAP.md'),
      'utf8',
    );
    const srcFiles = walkFiles(path.join(PROJECT_ROOT, 'src'), (filePath) => {
      const normalized = filePath.replace(/\\/g, '/');
      if (normalized.includes('/src/test/')) return false;
      if (normalized.endsWith('vite-env.d.ts')) return false;
      return normalized.endsWith('.ts') || normalized.endsWith('.tsx');
    }).map((f) => path.relative(PROJECT_ROOT, f).replace(/\\/g, '/'));

    expect(srcFiles.length).toBeGreaterThan(5);
    for (const relFile of srcFiles) {
      const baseName = path.posix.basename(relFile);
      expect(
        mapContent.includes(relFile) || mapContent.includes(baseName),
        `docs/PROJECT_MAP.md missing reference to ${relFile}`,
      ).toBe(true);
    }
  });

  test('[F-31][Tier 1] docs/PROJECT_MAP.md documents build/model/verification scripts and root config files', async () => {
    const mapContent = fs.readFileSync(
      path.join(PROJECT_ROOT, 'docs', 'PROJECT_MAP.md'),
      'utf8',
    );

    const scriptFiles = fs
      .readdirSync(path.join(PROJECT_ROOT, 'scripts'))
      .filter((f) => f.endsWith('.mjs'));
    for (const scriptFile of scriptFiles) {
      expect(mapContent).toContain(scriptFile);
    }

    for (const cfg of [
      'package.json',
      'vite.config.ts',
      'vitest.config.ts',
      'playwright.config.ts',
      'netlify.toml',
      'tsconfig.json',
    ]) {
      expect(fs.existsSync(path.join(PROJECT_ROOT, cfg))).toBe(true);
      expect(mapContent).toContain(cfg);
    }
  });

  test('[F-31][Tier 1] docs/PROJECT_MAP.md documents core exported contracts and domain utilities', async () => {
    const mapContent = fs.readFileSync(
      path.join(PROJECT_ROOT, 'docs', 'PROJECT_MAP.md'),
      'utf8',
    );
    const contractsSrc = fs.readFileSync(
      path.join(PROJECT_ROOT, 'src', 'domain', 'contracts.ts'),
      'utf8',
    );
    const dateShiftSrc = fs.readFileSync(
      path.join(PROJECT_ROOT, 'src', 'domain', 'dateShift.ts'),
      'utf8',
    );

    for (const symbol of ['TEST_IDS', 'ISchoolRepository', 'IFaceRecognitionEngine']) {
      expect(contractsSrc).toContain(symbol);
      expect(mapContent).toContain(symbol);
    }
    for (const util of [
      'getLocalDateString',
      'resolveEffectiveShift',
      'normalizeText',
    ]) {
      expect(dateShiftSrc).toContain(util);
      expect(mapContent).toContain(util);
    }
  });

  test('[F-31][Tier 1] docs/PROJECT_MAP.md documents the Vitest and Playwright E2E test directories', async () => {
    const mapContent = fs.readFileSync(
      path.join(PROJECT_ROOT, 'docs', 'PROJECT_MAP.md'),
      'utf8',
    );
    for (const testDir of [
      'src/test',
      'tests/e2e/fixtures',
      'tests/e2e/helpers',
      'tests/e2e/tier1',
      'tests/e2e/tier2',
      'tests/e2e/tier3',
      'tests/e2e/tier4',
    ]) {
      expect(fs.existsSync(path.join(PROJECT_ROOT, testDir))).toBe(true);
      expect(mapContent).toContain(testDir);
    }
  });

  // ---------------------------------------------------------------------------
  // F-32: Automated Synthetic + Browser E2E Verification (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-32][Tier 1] TypeScript typecheck passes cleanly (tsc --noEmit exit 0)', async () => {
    const res = runProjectCmd('npx', ['tsc', '--noEmit']);
    expect(res.status, `tsc failed:\n${res.stdout}\n${res.stderr}`).toBe(0);
  });

  test('[F-32][Tier 1] Vitest synthetic suite passes and covers AC2 (a)-(f) plus AC3 IDB/Backup', async () => {
    const res = runProjectCmd('npm', ['test']);
    expect(res.status, `vitest failed:\n${res.stdout}\n${res.stderr}`).toBe(0);

    const testFiles = walkFiles(path.join(PROJECT_ROOT, 'src', 'test'), (f) =>
      /\.test\.tsx?$/.test(f),
    );
    expect(testFiles.length).toBeGreaterThanOrEqual(2);

    const combinedTests = testFiles
      .map((f) => fs.readFileSync(f, 'utf8'))
      .join('\n');

    expect(combinedTests).toMatch(/matchFaceDescriptor|matchThreshold/);
    expect(combinedTests).toMatch(/registerPortariaEntry|already_checked_in/);
    expect(combinedTests).toMatch(/getKitchenDashboard|requestedForecastCount/);
    expect(combinedTests).toMatch(/confirmSnackPickup|blocked_already_delivered/);
    expect(combinedTests).toMatch(/releaseExceptionalSnack|exceptional/);
    expect(combinedTests).toMatch(/searchStudents|normalizeText/);
    expect(combinedTests).toMatch(/exportBackupJson|importBackupJson/);
  });

  test('[F-32][Tier 1] Build verification audit (scripts/verify-build.mjs) passes against dist/ and netlify.toml', async () => {
    const res = spawnSync(
      process.execPath,
      [path.join(PROJECT_ROOT, 'scripts', 'verify-build.mjs')],
      { cwd: PROJECT_ROOT, encoding: 'utf8' },
    );
    expect(res.status, `verify-build failed:\n${res.stdout}\n${res.stderr}`).toBe(0);
    expect(res.stdout).toContain('[verify-build] PASS');
  });

  test('[F-32][Tier 1] Synthetic .y4m/.png portrait fixtures and BackupPayloadV1 vector generators are valid', async () => {
    for (const y4mPath of [
      FIXTURE_PATHS.FACE_A_Y4M,
      FIXTURE_PATHS.FACE_B_Y4M,
      FIXTURE_PATHS.NO_FACE_Y4M,
      FIXTURE_PATHS.MULTI_FACE_Y4M,
    ]) {
      expect(fs.existsSync(y4mPath)).toBe(true);
      const buf = fs.readFileSync(y4mPath);
      expect(buf.byteLength).toBeGreaterThan(100);
      const header = buf.subarray(0, 64).toString('ascii');
      expect(header.startsWith('YUV4MPEG2')).toBe(true);
      expect(buf.includes('FRAME')).toBe(true);
    }

    for (const pngPath of [FIXTURE_PATHS.FACE_A_PNG, FIXTURE_PATHS.FACE_B_PNG]) {
      expect(fs.existsSync(pngPath)).toBe(true);
      const buf = fs.readFileSync(pngPath);
      expect(buf.byteLength).toBeGreaterThan(100);
      expect(Array.from(buf.subarray(0, 8))).toEqual([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);
    }

    const v1 = makeSyntheticDescriptor(1);
    const v2 = makeSyntheticDescriptor(2);
    expect(v1).toHaveLength(128);
    expect(v1.every(Number.isFinite)).toBe(true);
    expect(euclideanDistance(v1, v1)).toBe(0);
    expect(euclideanDistance(v1, v2)).toBeGreaterThan(0);

    const payload = makeBackupPayloadV1({
      data: { students: [makeSyntheticStudent()] },
    });
    expect(payload.app).toBe('escola-presenca-lanche-pwa');
    expect(payload.schemaVersion).toBe(1);
    expect(payload.data.students[0]!.descriptors[0]).toHaveLength(128);
  });

  test('[F-32][Tier 1] Preview dist/ serves all 5 open routes with zero external network calls and zero uncaught page errors', async ({
    page,
  }) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));
    const audit = attachExternalNetworkAudit(page);
    try {
      for (const route of [
        ROUTES.portaria,
        ROUTES.refeitorio,
        ROUTES.cozinha,
        ROUTES.alunos,
        ROUTES.dados,
      ]) {
        await navigateOpenRoute(page, route);
        await assertNoAuthPrompt(page);
      }
      audit.assertZeroExternalRequests();
      expect(pageErrors).toHaveLength(0);
    } finally {
      audit.detach();
    }
  });
});
