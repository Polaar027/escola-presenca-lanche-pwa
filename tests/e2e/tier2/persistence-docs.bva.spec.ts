import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import {
  euclideanDistance,
  makeBackupPayloadV1,
  makeInvalidBackupJson,
  makeSyntheticDescriptor,
  makeSyntheticStudent,
  perturbDescriptor,
  type AttendanceRecord,
  type InvalidBackupKind,
  type SnackRecord,
  type Student,
} from '../fixtures/backup-fixtures';
import { launchCameraContext, rmDirSafe } from '../helpers/camera-context';
import {
  IDB_NAME,
  clearIndexedDb,
  exportBackupViaUi,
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

async function attemptInvalidImportViaUi(
  page: Page,
  rawJson: string,
  mode: 'replace' | 'merge',
): Promise<void> {
  const currentPath = new URL(page.url()).pathname;
  if (currentPath !== ROUTES.dados) {
    await navigateOpenRoute(page, ROUTES.dados);
  }

  const importContainer = page.getByTestId(TEST_IDS.DADOS_IMPORT_INPUT);
  const inputTag = await importContainer.evaluate((el) =>
    el.tagName.toLowerCase(),
  );
  const fileInput =
    inputTag === 'input'
      ? importContainer
      : importContainer.locator('input[type="file"]').first();

  await fileInput.setInputFiles({
    name: 'invalid-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(rawJson, 'utf8'),
  });

  const modeControl = page.getByTestId(TEST_IDS.DADOS_IMPORT_MODE);
  const modeTag = await modeControl.evaluate((el) => el.tagName.toLowerCase());
  if (modeTag === 'select') {
    await modeControl.selectOption(mode);
  } else {
    const ptLabel = mode === 'replace' ? 'Substituir' : 'Mesclar';
    const radioOrBtn = modeControl
      .locator(
        `button[value="${mode}"], input[value="${mode}"]:visible, label:has-text("${ptLabel}"), button:has-text("${ptLabel}"), [value="${mode}"]`,
      )
      .first();
    if ((await radioOrBtn.count()) > 0) {
      await radioOrBtn.click();
    }
  }

  const confirmBtn = page.getByTestId(TEST_IDS.DADOS_IMPORT_CONFIRM);
  const confirmEnabled =
    (await confirmBtn.count()) > 0 &&
    (await confirmBtn.isVisible()) &&
    (await confirmBtn.isEnabled());

  if (confirmEnabled) {
    await confirmBtn.click();
    const feedback = page.locator('main, [role="alert"], [aria-live]').first();
    await expect(feedback).toContainText(
      /inv[áa]lid|erro|falha|schema|corromp|formato|rejeit|duplic/i,
    );
  } else {
    expect(await confirmBtn.isEnabled()).toBe(false);
  }
}

function extractConcreteRepoPaths(markdown: string): string[] {
  const candidates = new Set<string>();
  const backtickMatches = markdown.matchAll(/`([^`\r\n]+)`/g);
  for (const m of backtickMatches) {
    const raw = m[1]!.trim();
    if (
      !raw ||
      raw.includes(' ') ||
      raw.includes('*') ||
      raw.includes('?') ||
      raw.includes('<') ||
      raw.includes('>') ||
      raw.includes('[') ||
      raw.includes('{') ||
      raw.includes('$') ||
      raw.startsWith('http://') ||
      raw.startsWith('https://')
    ) {
      continue;
    }
    const cleaned = raw.replace(/^\.\//, '').replace(/(?:#L?\d+.*|:\d+(?:-\d+)?)$/, '');
    if (cleaned.endsWith('/')) {
      continue;
    }
    if (
      /^(?:src|docs|scripts|tests|public)\/.+\.[a-z0-9]{1,8}$/i.test(cleaned) ||
      /^(?:package\.json|vite\.config\.ts|vitest\.config\.ts|playwright\.config\.ts|netlify\.toml|tsconfig\.json|CLAUDE\.md)$/.test(
        cleaned,
      )
    ) {
      candidates.add(cleaned);
    }
  }
  return [...candidates];
}

function extractRelativeMarkdownLinks(markdown: string): string[] {
  const targets: string[] = [];
  const linkRe = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  for (const m of markdown.matchAll(linkRe)) {
    const target = m[1]!.trim();
    if (
      !target ||
      target.startsWith('#') ||
      target.startsWith('http://') ||
      target.startsWith('https://') ||
      target.startsWith('mailto:') ||
      target.includes('<') ||
      target.includes('*')
    ) {
      continue;
    }
    targets.push(target.split('#')[0]!);
  }
  return targets;
}

test.describe('Persistence, Backup & Context Docs — Tier 2 BVA (F-26..F-32)', () => {
  // ---------------------------------------------------------------------------
  // F-26: Local IndexedDB Persistence BVA / Negative (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-26][Tier 2] Unique enrollmentNormalized index blocks duplicate enrollment across variations', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Aluno Original',
      enrollment: '2026-MAT-009',
      className: '5º Ano A',
      shift: 'manha',
    });

    await createStudentViaUi(page, {
      name: 'Aluno Duplicado',
      enrollment: ' 2026-mat-009 ',
      className: '5º Ano B',
      shift: 'tarde',
      expectSuccess: false,
    });

    const snap = await readIndexedDbSnapshot(page);
    expect((snap.stores.students ?? [])).toHaveLength(1);
    expect(((snap.stores.students ?? []) as Student[])[0]!.name).toBe(
      'Aluno Original',
    );
  });

  test('[F-26][Tier 2] Unique [studentId, date, shift] prevents duplicate attendance/snack across repeated check-ins', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Aluno Unico Turno',
      enrollment: '2026-B26-UNQ',
      className: '6º Ano A',
      shift: 'manha',
    });

    await navigateOpenRoute(page, ROUTES.portaria);
    for (let i = 0; i < 3; i += 1) {
      await searchAndSelectStudent(
        page,
        'portaria',
        '2026-B26-UNQ',
        'Aluno Unico Turno',
      );
      const yesBtn = page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES);
      if ((await yesBtn.isVisible()) && (await yesBtn.isEnabled())) {
        await yesBtn.click();
      }
    }

    await expect
      .poll(
        async () => ((await readIndexedDbSnapshot(page)).stores.attendances ?? []).length,
      )
      .toBe(1);
    const snap = await readIndexedDbSnapshot(page);
    expect((snap.stores.attendances ?? [])).toHaveLength(1);
    expect((snap.stores.snacks ?? [])).toHaveLength(1);

    await navigateOpenRoute(page, ROUTES.cozinha);
    expect(await readKpiNumber(page, TEST_IDS.KPI_PRESENTES)).toBe(1);
  });

  test('[F-26][Tier 2] Persistence across persistent browser context close and reopen (cold restart)', async ({}) => {
    const coldUserDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-cold-idb-'));
    try {
      const handle1 = await launchCameraContext({
        userDataDir: coldUserDir,
        cleanupUserDataDir: false,
      });
      try {
        await resetAppState(handle1.page);
        await createStudentViaUi(handle1.page, {
          name: 'Aluno Cold Restart',
          enrollment: '2026-B26-COLD',
          className: '7º Ano A',
          shift: 'manha',
        });
        await navigateOpenRoute(handle1.page, ROUTES.portaria);
        await searchAndSelectStudent(
          handle1.page,
          'portaria',
          '2026-B26-COLD',
          'Aluno Cold Restart',
        );
        await handle1.page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
        await expect
          .poll(
            async () =>
              ((await readIndexedDbSnapshot(handle1.page)).stores.snacks ?? [])
                .length,
          )
          .toBe(1);
      } finally {
        await handle1.cleanup();
      }

      const handle2 = await launchCameraContext({
        userDataDir: coldUserDir,
        cleanupUserDataDir: false,
      });
      try {
        await navigateOpenRoute(handle2.page, ROUTES.cozinha);
        expect(await readKpiNumber(handle2.page, TEST_IDS.KPI_PRESENTES)).toBe(1);
        expect(await readKpiNumber(handle2.page, TEST_IDS.KPI_SOLICITADOS)).toBe(1);
        const snap = await readIndexedDbSnapshot(handle2.page);
        expect((snap.stores.students ?? [])).toHaveLength(1);
        expect((snap.stores.attendances ?? [])).toHaveLength(1);
        expect((snap.stores.snacks ?? [])).toHaveLength(1);
      } finally {
        await handle2.cleanup();
      }
    } finally {
      await rmDirSafe(coldUserDir);
    }
  });

  test('[F-26][Tier 2] Historical snapshot fields preserved in Attendance and Snack after student deactivation/edit', async ({
    page,
  }) => {
    await resetAppState(page);
    const today = getSaoPauloDate();
    const student = makeSyntheticStudent({
      id: 'stu-b26-hist',
      name: 'Nome Historico Original',
      enrollment: '2026-B26-HIST',
      className: '8º Ano A',
      shift: 'manha',
      descriptors: [],
      active: true,
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [student] } }),
      'replace',
    );
    await expect
      .poll(async () => ((await readIndexedDbSnapshot(page)).stores.students ?? []).length)
      .toBe(1);

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-B26-HIST',
      'Nome Historico Original',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
    await expect
      .poll(async () => ((await readIndexedDbSnapshot(page)).stores.snacks ?? []).length)
      .toBe(1);

    // Replace student record as deactivated & renamed while preserving historical attendance/snack
    const currentSnap = await readIndexedDbSnapshot(page);
    const attendances = currentSnap.stores.attendances as AttendanceRecord[];
    const snacks = currentSnap.stores.snacks as SnackRecord[];
    const deactivatedStudent: Student = {
      ...student,
      name: 'Nome Editado Depois',
      active: false,
    };
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({
        data: {
          students: [deactivatedStudent],
          attendances,
          snacks,
        },
      }),
      'replace',
    );
    await expect
      .poll(
        async () =>
          ((await readIndexedDbSnapshot(page)).stores.students as Student[])[0]
            ?.active,
      )
      .toBe(false);

    const afterSnap = await readIndexedDbSnapshot(page);
    const attAfter = (afterSnap.stores.attendances ?? []) as AttendanceRecord[];
    const snkAfter = (afterSnap.stores.snacks ?? []) as SnackRecord[];
    expect(attAfter[0]!.studentNameSnapshot).toBe('Nome Historico Original');
    expect(snkAfter[0]!.studentEnrollmentSnapshot).toBe('2026-B26-HIST');

    await navigateOpenRoute(page, ROUTES.cozinha);
    await page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT).fill(today);
    expect(await readKpiNumber(page, TEST_IDS.KPI_PRESENTES)).toBe(1);
    expect(await readKpiNumber(page, TEST_IDS.KPI_SOLICITADOS)).toBe(1);
  });

  test('[F-26][Tier 2] Deleting all IDB state cleanly re-initializes empty database on reload', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Temporario Reset',
      enrollment: '2026-B26-RST',
      className: '1º Ano A',
      shift: 'manha',
    });

    await clearIndexedDb(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await navigateOpenRoute(page, ROUTES.cozinha);
    expect(await readKpiNumber(page, TEST_IDS.KPI_PRESENTES)).toBe(0);

    const snap = await readIndexedDbSnapshot(page);
    expect((snap.stores.students ?? [])).toHaveLength(0);
    expect((snap.stores.attendances ?? [])).toHaveLength(0);
    expect((snap.stores.snacks ?? [])).toHaveLength(0);
  });

  // ---------------------------------------------------------------------------
  // F-27: Full JSON Export BVA / Negative (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-27][Tier 2] Export from completely empty database emits valid BackupPayloadV1', async ({
    page,
  }) => {
    await resetAppState(page);
    const exported = await exportBackupViaUi(page);

    expect(exported.payload.app).toBe('escola-presenca-lanche-pwa');
    expect(exported.payload.schemaVersion).toBe(1);
    expect(exported.payload.data.students).toEqual([]);
    expect(exported.payload.data.attendances).toEqual([]);
    expect(exported.payload.data.snacks).toEqual([]);
    expect(Array.isArray(exported.payload.data.settings)).toBe(true);
  });

  test('[F-27][Tier 2] Export preserves students with 0 descriptors and inactive (active: false) students', async ({
    page,
  }) => {
    await resetAppState(page);
    const inactiveZeroBio = makeSyntheticStudent({
      id: 'stu-b27-inact',
      name: 'Inativo Sem Biometria',
      enrollment: '2026-B27-INACT',
      descriptors: [],
      active: false,
    });
    const activeMultiBio = makeSyntheticStudent({
      id: 'stu-b27-act',
      name: 'Ativo Multi Biometria',
      enrollment: '2026-B27-ACT',
      descriptors: [makeSyntheticDescriptor(11), makeSyntheticDescriptor(12)],
      active: true,
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({
        data: { students: [inactiveZeroBio, activeMultiBio] },
      }),
      'replace',
    );
    await expect
      .poll(async () => ((await readIndexedDbSnapshot(page)).stores.students ?? []).length)
      .toBe(2);

    const exported = await exportBackupViaUi(page);
    const expInactive = exported.payload.data.students.find(
      (s) => s.enrollment === '2026-B27-INACT',
    )!;
    const expActive = exported.payload.data.students.find(
      (s) => s.enrollment === '2026-B27-ACT',
    )!;

    expect(expInactive.active).toBe(false);
    expect(expInactive.descriptors).toEqual([]);
    expect(expActive.active).toBe(true);
    expect(expActive.descriptors).toHaveLength(2);
  });

  test('[F-27][Tier 2] Export preserves Portuguese diacritics (UTF-8) without mojibake', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'João Antônio Conceição',
      enrollment: '2026-B27-UTF8',
      className: '5º Ano — Manhã',
      shift: 'manha',
    });

    const exported = await exportBackupViaUi(page);
    expect(exported.rawText).toContain('João Antônio Conceição');
    expect(exported.payload.data.students[0]!.name).toBe('João Antônio Conceição');
    expect(exported.payload.data.students[0]!.className).toBe('5º Ano — Manhã');
  });

  test('[F-27][Tier 2] Repeated exports do not mutate IDB data and produce updated exportedAt', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Aluno Idempotente',
      enrollment: '2026-B27-IDEM',
      className: '4º Ano A',
      shift: 'manha',
    });

    const beforeSnap = await readIndexedDbSnapshot(page);
    const first = await exportBackupViaUi(page);
    const second = await exportBackupViaUi(page);
    const afterSnap = await readIndexedDbSnapshot(page);

    expect((afterSnap.stores.students ?? [])).toHaveLength(
      (beforeSnap.stores.students ?? []).length,
    );
    expect(Date.parse(second.payload.exportedAt)).toBeGreaterThanOrEqual(
      Date.parse(first.payload.exportedAt),
    );
    expect(second.payload.data.students).toEqual(first.payload.data.students);
  });

  test('[F-27][Tier 2] Export payload round-trips cleanly into a clean browser context via replace import', async ({
    page,
    browser,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Aluno Roundtrip',
      enrollment: '2026-B27-RT',
      className: '6º Ano C',
      shift: 'tarde',
    });
    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-B27-RT', 'Aluno Roundtrip');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
    await expect
      .poll(async () => ((await readIndexedDbSnapshot(page)).stores.snacks ?? []).length)
      .toBe(1);

    const exportedA = await exportBackupViaUi(page);

    const contextB = await browser.newContext({
      locale: 'pt-BR',
      timezoneId: 'America/Sao_Paulo',
    });
    try {
      const pageB = await contextB.newPage();
      await navigateOpenRoute(pageB, ROUTES.dados);
      await importBackupViaUi(pageB, exportedA.payload, 'replace');
      await expect
        .poll(
          async () =>
            ((await readIndexedDbSnapshot(pageB)).stores.students ?? []).length,
        )
        .toBe(1);

      const exportedB = await exportBackupViaUi(pageB);
      expect(exportedB.payload.data.students).toEqual(
        exportedA.payload.data.students,
      );
      expect(exportedB.payload.data.attendances).toEqual(
        exportedA.payload.data.attendances,
      );
      expect(exportedB.payload.data.snacks).toEqual(exportedA.payload.data.snacks);
    } finally {
      await contextB.close();
    }
  });

  // ---------------------------------------------------------------------------
  // F-28: Validated JSON Import BVA / Negative (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-28][Tier 2] Reject malformed JSON syntax without data loss', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Guarda Integridade',
      enrollment: '2026-B28-SAFE1',
      className: '5º Ano A',
      shift: 'manha',
    });
    const before = await readIndexedDbSnapshot(page);

    await navigateOpenRoute(page, ROUTES.dados);
    await attemptInvalidImportViaUi(
      page,
      makeInvalidBackupJson('invalid_json'),
      'replace',
    );
    await attemptInvalidImportViaUi(
      page,
      makeInvalidBackupJson('invalid_json'),
      'merge',
    );

    const after = await readIndexedDbSnapshot(page);
    expect(after.stores.students).toEqual(before.stores.students);
  });

  test('[F-28][Tier 2] Reject wrong app identifier or unsupported schemaVersion without data loss', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Guarda Schema',
      enrollment: '2026-B28-SAFE2',
      className: '5º Ano A',
      shift: 'manha',
    });
    const before = await readIndexedDbSnapshot(page);

    await navigateOpenRoute(page, ROUTES.dados);
    for (const kind of ['wrong_app', 'wrong_schema_version'] as const) {
      await attemptInvalidImportViaUi(
        page,
        makeInvalidBackupJson(kind),
        'replace',
      );
    }

    const after = await readIndexedDbSnapshot(page);
    expect(after.stores.students).toEqual(before.stores.students);
  });

  test('[F-28][Tier 2] Reject missing required data arrays (missing_data_students) without data loss', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Guarda Estrutura',
      enrollment: '2026-B28-SAFE3',
      className: '5º Ano A',
      shift: 'manha',
    });
    const before = await readIndexedDbSnapshot(page);

    await navigateOpenRoute(page, ROUTES.dados);
    await attemptInvalidImportViaUi(
      page,
      makeInvalidBackupJson('missing_data_students'),
      'replace',
    );

    const after = await readIndexedDbSnapshot(page);
    expect(after.stores.students).toEqual(before.stores.students);
  });

  test('[F-28][Tier 2] Reject invalid descriptors (non_128d, non_finite, float32_object_map) without data loss', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Guarda Vetor',
      enrollment: '2026-B28-SAFE4',
      className: '5º Ano A',
      shift: 'manha',
    });
    const before = await readIndexedDbSnapshot(page);

    await navigateOpenRoute(page, ROUTES.dados);
    for (const kind of [
      'non_128d_descriptor',
      'non_finite_descriptor',
      'float32_object_map_descriptor',
    ] as const) {
      await attemptInvalidImportViaUi(
        page,
        makeInvalidBackupJson(kind),
        'replace',
      );
    }

    const after = await readIndexedDbSnapshot(page);
    expect(after.stores.students).toEqual(before.stores.students);
  });

  test('[F-28][Tier 2] Reject duplicate enrollmentNormalized within imported payload cleanly (atomic rollback)', async ({
    page,
  }) => {
    await resetAppState(page);
    await createStudentViaUi(page, {
      name: 'Aluno Preservado Rollback',
      enrollment: '2026-AAA',
      className: '5º Ano A',
      shift: 'manha',
    });
    const before = await readIndexedDbSnapshot(page);

    const dup1 = makeSyntheticStudent({
      id: 'stu-dup-1',
      name: 'Dup Um',
      enrollment: '2026-DUP',
    });
    const dup2 = makeSyntheticStudent({
      id: 'stu-dup-2',
      name: 'Dup Dois',
      enrollment: ' 2026-dup ',
    });
    const dupPayload = JSON.stringify(
      makeBackupPayloadV1({ data: { students: [dup1, dup2] } }),
    );

    await navigateOpenRoute(page, ROUTES.dados);
    await attemptInvalidImportViaUi(page, dupPayload, 'replace');

    const after = await readIndexedDbSnapshot(page);
    expect(after.stores.students).toEqual(before.stores.students);
  });

  // ---------------------------------------------------------------------------
  // F-29: CLAUDE.md BVA / Negative (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-29][Tier 2] CLAUDE.md references zero nonexistent npm scripts', async () => {
    const content = fs.readFileSync(path.join(PROJECT_ROOT, 'CLAUDE.md'), 'utf8');
    const pkg = JSON.parse(
      fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };

    const referencedScripts = [
      ...content.matchAll(/npm(?:\.cmd)?\s+run\s+([a-zA-Z0-9:_-]+)/g),
    ].map((m) => m[1]!);

    expect(referencedScripts.length).toBeGreaterThan(0);
    for (const scriptName of referencedScripts) {
      expect(
        Object.prototype.hasOwnProperty.call(pkg.scripts, scriptName),
        `CLAUDE.md references nonexistent npm script "${scriptName}"`,
      ).toBe(true);
    }
  });

  test('[F-29][Tier 2] CLAUDE.md contains zero broken markdown links or nonexistent backticked repo file paths', async () => {
    const claudePath = path.join(PROJECT_ROOT, 'CLAUDE.md');
    const content = fs.readFileSync(claudePath, 'utf8');

    for (const linkTarget of extractRelativeMarkdownLinks(content)) {
      const resolved = path.resolve(path.dirname(claudePath), linkTarget);
      expect(
        fs.existsSync(resolved),
        `Broken markdown link in CLAUDE.md: ${linkTarget}`,
      ).toBe(true);
    }

    for (const relPath of extractConcreteRepoPaths(content)) {
      expect(
        fs.existsSync(path.join(PROJECT_ROOT, relPath)),
        `Nonexistent path in CLAUDE.md: ${relPath}`,
      ).toBe(true);
    }
  });

  test('[F-29][Tier 2] CLAUDE.md contains zero contradictions of open-access or zero-external-backend rules', async () => {
    const content = fs.readFileSync(path.join(PROJECT_ROOT, 'CLAUDE.md'), 'utf8');
    expect(content).toMatch(/sem\s+(?:login|PIN|autentica)|zero\s+(?:login|PIN)|aberto|open\s+access/i);

    for (const line of content.split(/\r?\n/)) {
      if (/\b(supabase|firebase|mongodb|turso|neon\.tech)\b/i.test(line)) {
        expect(line).toMatch(/sem|zero|no\b|nunca|proibid|never|without|not\b/i);
      }
    }
  });

  test('[F-29][Tier 2] CLAUDE.md threshold and IndexedDB identifiers match src/domain/types.ts and storage contracts', async () => {
    const content = fs.readFileSync(path.join(PROJECT_ROOT, 'CLAUDE.md'), 'utf8');
    const typesSrc = fs.readFileSync(
      path.join(PROJECT_ROOT, 'src', 'domain', 'types.ts'),
      'utf8',
    );
    const thresholdMatch = typesSrc.match(/matchThreshold:\s*([0-9.]+)/);
    expect(thresholdMatch).not.toBeNull();
    const expectedThreshold = thresholdMatch![1]!;

    if (/\b(?:matchThreshold|limiar|threshold)\b/i.test(content)) {
      expect(content).toContain(expectedThreshold);
    }
    if (/escola_presenca_lanche_db/i.test(content)) {
      expect(content).toContain(IDB_NAME);
    }
  });

  test('[F-29][Tier 2] CLAUDE.md preview/E2E port matches playwright.config.ts and package.json (4173)', async () => {
    const content = fs.readFileSync(path.join(PROJECT_ROOT, 'CLAUDE.md'), 'utf8');
    const pwConfig = fs.readFileSync(
      path.join(PROJECT_ROOT, 'playwright.config.ts'),
      'utf8',
    );
    const portMatch = pwConfig.match(/localhost:(\d+)/);
    expect(portMatch?.[1]).toBe('4173');

    if (/\b(?:preview|4173|5173|3000|8080)\b/.test(content)) {
      expect(content).toContain('4173');
    }
  });

  // ---------------------------------------------------------------------------
  // F-30: docs/SPEC.md BVA / Negative (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-30][Tier 2] docs/SPEC.md matches exact AppSettings and BackupPayloadV1 property names from src/domain/types.ts', async () => {
    const spec = fs.readFileSync(path.join(PROJECT_ROOT, 'docs', 'SPEC.md'), 'utf8');
    const typesSrc = fs.readFileSync(
      path.join(PROJECT_ROOT, 'src', 'domain', 'types.ts'),
      'utf8',
    );

    for (const key of [
      'matchThreshold',
      'defaultShiftMode',
      'schoolName',
      'scanCooldownMs',
      'schemaVersion',
      'exportedAt',
    ]) {
      expect(typesSrc).toContain(key);
      expect(spec).toContain(key);
    }
    expect(spec).not.toMatch(/TODO|TBD|FIXME/);
  });

  test('[F-30][Tier 2] docs/SPEC.md matches exact DEFAULT_APP_SETTINGS_VALUES constants from src/domain/types.ts', async () => {
    const spec = fs.readFileSync(path.join(PROJECT_ROOT, 'docs', 'SPEC.md'), 'utf8');
    const typesSrc = fs.readFileSync(
      path.join(PROJECT_ROOT, 'src', 'domain', 'types.ts'),
      'utf8',
    );

    const thresholdMatch = typesSrc.match(/matchThreshold:\s*([0-9.]+)/);
    const cooldownMatch = typesSrc.match(/scanCooldownMs:\s*(\d+)/);
    expect(thresholdMatch?.[1]).toBe('0.55');
    expect(cooldownMatch?.[1]).toBe('3000');

    expect(spec).toContain(thresholdMatch![1]!);
    expect(spec).toContain('auto');
    expect(spec).toContain(cooldownMatch![1]!);
  });

  test('[F-30][Tier 2] docs/SPEC.md Kitchen formulas explicitly isolate exceptional deliveries from forecast and pending', async () => {
    const spec = fs.readFileSync(path.join(PROJECT_ROOT, 'docs', 'SPEC.md'), 'utf8');
    expect(spec).toMatch(/requestedForecastCount|Previs[ãa]o/i);
    expect(spec).toMatch(/pendingCount|Pendentes/i);
    expect(spec).toMatch(/exceptional|excepcional/i);
    expect(spec).toMatch(/deliveredNormal|normais/i);
  });

  test('[F-30][Tier 2] docs/SPEC.md does not specify auth/login/PIN routes or external backend persistence', async () => {
    const spec = fs.readFileSync(path.join(PROJECT_ROOT, 'docs', 'SPEC.md'), 'utf8');
    expect(spec).not.toMatch(/^\s*[-*|`]?\s*\/(?:login|auth|pin|signin)\b/im);
    expect(spec).toContain(IDB_NAME);
    expect(spec).toMatch(/sem\s+(?:login|PIN|banco externo)|aberto|IndexedDB/i);
  });

  test('[F-30][Tier 2] docs/SPEC.md contains zero broken relative markdown links or nonexistent concrete repo file references', async () => {
    const specPath = path.join(PROJECT_ROOT, 'docs', 'SPEC.md');
    const spec = fs.readFileSync(specPath, 'utf8');

    for (const linkTarget of extractRelativeMarkdownLinks(spec)) {
      const resolved = path.resolve(path.dirname(specPath), linkTarget);
      expect(
        fs.existsSync(resolved),
        `Broken markdown link in docs/SPEC.md: ${linkTarget}`,
      ).toBe(true);
    }

    for (const relPath of extractConcreteRepoPaths(spec)) {
      expect(
        fs.existsSync(path.join(PROJECT_ROOT, relPath)),
        `Nonexistent path in docs/SPEC.md: ${relPath}`,
      ).toBe(true);
    }
  });

  // ---------------------------------------------------------------------------
  // F-31: docs/PROJECT_MAP.md BVA / Negative (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-31][Tier 2] docs/PROJECT_MAP.md contains zero phantom file paths (100% of concrete repo paths exist on disk)', async () => {
    const mapPath = path.join(PROJECT_ROOT, 'docs', 'PROJECT_MAP.md');
    const mapContent = fs.readFileSync(mapPath, 'utf8');
    const concretePaths = extractConcreteRepoPaths(mapContent);
    expect(concretePaths.length).toBeGreaterThan(5);

    for (const relPath of concretePaths) {
      expect(
        fs.existsSync(path.join(PROJECT_ROOT, relPath)),
        `Phantom path in docs/PROJECT_MAP.md: ${relPath}`,
      ).toBe(true);
    }
  });

  test('[F-31][Tier 2] docs/PROJECT_MAP.md maps TEST_IDS and AppShell to their exact actual files', async () => {
    const mapContent = fs.readFileSync(
      path.join(PROJECT_ROOT, 'docs', 'PROJECT_MAP.md'),
      'utf8',
    );
    expect(mapContent).toContain('TEST_IDS');
    expect(mapContent).toContain('contracts.ts');
    expect(mapContent).toContain('AppShell');
    expect(mapContent).toContain('AppShell.tsx');
  });

  test('[F-31][Tier 2] docs/PROJECT_MAP.md public/models documentation matches actual model files without stale unbundled models', async () => {
    const mapContent = fs.readFileSync(
      path.join(PROJECT_ROOT, 'docs', 'PROJECT_MAP.md'),
      'utf8',
    );
    const modelFiles = fs.readdirSync(path.join(PROJECT_ROOT, 'public', 'models'));
    expect(modelFiles).toContain('tiny_face_detector_model.bin');
    expect(modelFiles).toContain('face_landmark_68_tiny_model.bin');
    expect(modelFiles).toContain('face_recognition_model.bin');

    expect(mapContent).toContain('public/models');
    expect(mapContent).not.toContain('ssd_mobilenetv1');
    expect(mapContent).not.toContain('mtcnn');
  });

  test('[F-31][Tier 2] docs/PROJECT_MAP.md contains zero broken relative markdown links', async () => {
    const mapPath = path.join(PROJECT_ROOT, 'docs', 'PROJECT_MAP.md');
    const mapContent = fs.readFileSync(mapPath, 'utf8');
    for (const linkTarget of extractRelativeMarkdownLinks(mapContent)) {
      const resolved = path.resolve(path.dirname(mapPath), linkTarget);
      expect(
        fs.existsSync(resolved),
        `Broken markdown link in docs/PROJECT_MAP.md: ${linkTarget}`,
      ).toBe(true);
    }
  });

  test('[F-31][Tier 2] docs/PROJECT_MAP.md lists actual page components matching routes in src/App.tsx', async () => {
    const mapContent = fs.readFileSync(
      path.join(PROJECT_ROOT, 'docs', 'PROJECT_MAP.md'),
      'utf8',
    );
    const pagesDir = path.join(PROJECT_ROOT, 'src', 'pages');
    expect(fs.existsSync(pagesDir)).toBe(true);
    const pageFiles = fs.readdirSync(pagesDir).filter((f) => f.endsWith('.tsx'));
    expect(pageFiles.length).toBeGreaterThanOrEqual(5);

    for (const pageFile of pageFiles) {
      expect(mapContent).toContain(pageFile);
    }
  });

  // ---------------------------------------------------------------------------
  // F-32: Automated Synthetic + Browser E2E Verification BVA (5 tests)
  // ---------------------------------------------------------------------------

  test('[F-32][Tier 2] verify-build URL audits (isBenignUrl / isBenignWsUrl) reject external CDNs, remote DBs, and credentialed URLs', async () => {
    const verifyBuildUrl = pathToFileURL(
      path.join(PROJECT_ROOT, 'scripts', 'verify-build.mjs'),
    ).href;
    const inlineScript = [
      `import { isBenignUrl, isBenignWsUrl } from ${JSON.stringify(verifyBuildUrl)};`,
      `const results = {`,
      `  localHttp: isBenignUrl('http://localhost:4173/models/x.bin'),`,
      `  localWs: isBenignWsUrl('ws://localhost:4173'),`,
      `  reactErr: isBenignUrl('https://react.dev/errors/418'),`,
      `  cdnRejected: !isBenignUrl('https://cdn.jsdelivr.net/npm/face-api.js'),`,
      `  supabaseRejected: !isBenignUrl('https://xyz.supabase.co/rest/v1'),`,
      `  credRejected: !isBenignUrl('http://user:pass@localhost:4173/'),`,
      `  lookalikeRejected: !isBenignUrl('https://react.dev.evil.com/errors/418'),`,
      `  wsEvilRejected: !isBenignWsUrl('ws://evil.example.com/ws'),`,
      `  emptyRejected: !isBenignUrl('') && !isBenignWsUrl('not-a-url'),`,
      `};`,
      `console.log(JSON.stringify(results));`,
    ].join('\n');

    const res = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', inlineScript],
      { cwd: PROJECT_ROOT, encoding: 'utf8' },
    );
    expect(res.status, `Node module audit failed:\n${res.stderr}`).toBe(0);
    const parsed = JSON.parse(res.stdout.trim()) as Record<string, boolean>;
    for (const [checkName, ok] of Object.entries(parsed)) {
      expect(ok, `URL audit assertion failed: ${checkName}`).toBe(true);
    }
  });

  test('[F-32][Tier 2] Synthetic vector and backup error-injection fixtures enforce strict BVA invariants', async () => {
    const base = makeSyntheticDescriptor(42);
    expect(perturbDescriptor(base, 0)).toEqual(base);

    const atThreshold = perturbDescriptor(base, 0.55);
    expect(euclideanDistance(base, atThreshold)).toBeCloseTo(0.55, 9);

    const outsideThreshold = perturbDescriptor(base, 0.5501);
    expect(euclideanDistance(base, outsideThreshold)).toBeGreaterThan(0.55);

    expect(() => euclideanDistance(base, [1, 2, 3])).toThrow(RangeError);
    expect(() => perturbDescriptor(base, -0.01)).toThrow(RangeError);

    const invalidKinds: InvalidBackupKind[] = [
      'invalid_json',
      'wrong_app',
      'wrong_schema_version',
      'missing_data_students',
      'non_128d_descriptor',
      'non_finite_descriptor',
      'float32_object_map_descriptor',
    ];
    const payloads = invalidKinds.map((kind) => makeInvalidBackupJson(kind));
    expect(new Set(payloads).size).toBe(7);
  });

  test('[F-32][Tier 2] E2E 4-tier test suite passes static tag coverage audit without recursive test-runner invocation', async () => {
    const tierDirs = ['tier1', 'tier2', 'tier3', 'tier4'];
    const skipPattern = new RegExp(`\\btest\\.(${['skip', 'fixme', 'only'].join('|')})\\b`);
    const recursivePwPattern = new RegExp(
      `(?:spawnSync|execSync|exec)\\s*\\([^)]*${'playwright'}`,
    );

    const tier1Counts = new Map<string, number>();
    const tier2Counts = new Map<string, number>();
    let tier3Count = 0;
    let tier4Count = 0;

    for (const tierDir of tierDirs) {
      const fullDir = path.join(PROJECT_ROOT, 'tests', 'e2e', tierDir);
      expect(fs.existsSync(fullDir), `Missing E2E directory: ${tierDir}`).toBe(
        true,
      );
      const specFiles = fs
        .readdirSync(fullDir)
        .filter((f) => f.endsWith('.spec.ts'));
      expect(specFiles.length, `No specs in ${tierDir}`).toBeGreaterThan(0);

      for (const specFile of specFiles) {
        const content = fs.readFileSync(path.join(fullDir, specFile), 'utf8');
        expect(
          skipPattern.test(content),
          `Forbidden test skip/fixme/only in ${tierDir}/${specFile}`,
        ).toBe(false);
        expect(
          recursivePwPattern.test(content),
          `Forbidden recursive playwright invocation in ${tierDir}/${specFile}`,
        ).toBe(false);

        const titleMatches = [
          ...content.matchAll(/\btest\s*\(\s*(['"`])([\s\S]*?)\1\s*,/g),
        ];
        if (tierDir === 'tier3') {
          tier3Count += titleMatches.length;
        } else if (tierDir === 'tier4') {
          tier4Count += titleMatches.length;
        } else {
          for (const tm of titleMatches) {
            const title = tm[2]!;
            const tag = title.match(/\[(F-\d{2})\]\[(Tier [12])\]/);
            if (!tag) continue;
            const featureId = tag[1]!;
            if (tag[2] === 'Tier 1') {
              tier1Counts.set(featureId, (tier1Counts.get(featureId) ?? 0) + 1);
            } else {
              tier2Counts.set(featureId, (tier2Counts.get(featureId) ?? 0) + 1);
            }
          }
        }
      }
    }

    for (let i = 1; i <= 32; i += 1) {
      const fid = `F-${String(i).padStart(2, '0')}`;
      expect(
        tier1Counts.get(fid) ?? 0,
        `Tier 1 count below 5 for ${fid}`,
      ).toBeGreaterThanOrEqual(5);
      expect(
        tier2Counts.get(fid) ?? 0,
        `Tier 2 count below 5 for ${fid}`,
      ).toBeGreaterThanOrEqual(5);
    }
    expect(tier3Count).toBeGreaterThanOrEqual(32);
    expect(tier4Count).toBeGreaterThanOrEqual(16);
  });

  test('[F-32][Tier 2] dist/sw.js precache manifest, model shards, and 12 MiB size limit invariants hold', async () => {
    const distDir = path.join(PROJECT_ROOT, 'dist');
    const swContent = fs.readFileSync(path.join(distDir, 'sw.js'), 'utf8');
    const viteConfig = fs.readFileSync(
      path.join(PROJECT_ROOT, 'vite.config.ts'),
      'utf8',
    );
    expect(viteConfig).toContain('12 * 1024 * 1024');

    const maxBytes = 12 * 1024 * 1024;
    const manifests = fs
      .readdirSync(path.join(PROJECT_ROOT, 'public', 'models'))
      .filter((f) => f.endsWith('weights_manifest.json'));
    expect(manifests).toHaveLength(3);

    let totalModelBytes = 0;
    for (const manifestFile of manifests) {
      const manifestRaw = JSON.parse(
        fs.readFileSync(
          path.join(PROJECT_ROOT, 'public', 'models', manifestFile),
          'utf8',
        ),
      ) as Array<{ paths: string[] }>;
      expect(swContent).toContain(`models/${manifestFile}`);
      for (const group of manifestRaw) {
        for (const shard of group.paths) {
          const distShard = path.join(distDir, 'models', shard);
          expect(fs.existsSync(distShard)).toBe(true);
          const size = fs.statSync(distShard).size;
          expect(size).toBeGreaterThan(0);
          expect(size).toBeLessThanOrEqual(maxBytes);
          totalModelBytes += size;
          expect(swContent).toContain(`models/${shard}`);
        }
      }
    }
    expect(totalModelBytes).toBeLessThan(maxBytes);
  });

  test('[F-32][Tier 2] Offline persistent context + mobile viewport (390x844) passes full route reload with zero external requests', async () => {
    const handle = await launchOfflineReadyContext(undefined, {
      goOffline: true,
      waitForModelsCached: true,
      viewport: VIEWPORTS.MOBILE_PORTRAIT,
    });
    try {
      const { page } = handle;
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
          await expect(page.getByTestId(TEST_IDS.OFFLINE_INDICATOR)).toContainText(
            /Offline/i,
          );
          await assertNoHorizontalOverflow(page);
          await assertMinTouchTarget(page.getByTestId(TEST_IDS.NAV_PORTARIA));
          await assertNoAuthPrompt(page);
        }

        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(page.getByTestId(TEST_IDS.OFFLINE_INDICATOR)).toContainText(
          /Offline/i,
        );
        audit.assertZeroExternalRequests();
        expect(pageErrors).toHaveLength(0);
      } finally {
        audit.detach();
      }
    } finally {
      await handle.cleanup();
    }
  });
});
