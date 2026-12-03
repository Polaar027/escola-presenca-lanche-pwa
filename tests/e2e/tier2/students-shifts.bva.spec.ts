import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  makeBackupPayloadV1,
  makeInvalidBackupJson,
  makeSyntheticDescriptor,
  makeSyntheticStudent,
  type AttendanceRecord,
  type Shift,
  type SnackRecord,
  type Student,
} from '../fixtures/backup-fixtures';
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

function findAlunoRow(page: Page, uniqueText: string): Locator {
  const list = page.getByTestId(TEST_IDS.ALUNOS_LIST);
  return list
    .getByText(uniqueText, { exact: false })
    .first()
    .locator('xpath=ancestor::*[self::li or self::tr or self::article or .//button][1]');
}

async function clickRowAction(
  row: Locator,
  labelPattern: RegExp,
): Promise<void> {
  const actionBtn = row
    .getByRole('button', { name: labelPattern })
    .or(row.locator('button, [role="switch"], [role="button"]').filter({ hasText: labelPattern }))
    .first();
  await expect(actionBtn).toBeVisible();
  await actionBtn.click();
}

async function editAlunoViaRow(
  page: Page,
  enrollment: string,
  updates: {
    name?: string;
    enrollment?: string;
    className?: string;
    shift?: Shift;
  },
): Promise<void> {
  const row = findAlunoRow(page, enrollment);
  await expect(row).toBeVisible();
  await clickRowAction(row, /editar|alterar/i);

  const dialog = page.getByRole('dialog');
  const hasDialog = (await dialog.count()) > 0 && (await dialog.first().isVisible());
  const scope: Page | Locator = hasDialog ? dialog.first() : page;

  const nameInput = hasDialog
    ? scope
        .getByTestId(TEST_IDS.ALUNO_FORM_NAME)
        .or(scope.getByLabel(/nome/i))
        .first()
    : page.getByTestId(TEST_IDS.ALUNO_FORM_NAME);
  const enrollmentInput = hasDialog
    ? scope
        .getByTestId(TEST_IDS.ALUNO_FORM_ENROLLMENT)
        .or(scope.getByLabel(/matr[ií]cula/i))
        .first()
    : page.getByTestId(TEST_IDS.ALUNO_FORM_ENROLLMENT);
  const classInput = hasDialog
    ? scope
        .getByTestId(TEST_IDS.ALUNO_FORM_CLASS)
        .or(scope.getByLabel(/turma/i))
        .first()
    : page.getByTestId(TEST_IDS.ALUNO_FORM_CLASS);
  const shiftSelect = hasDialog
    ? scope
        .getByTestId(TEST_IDS.ALUNO_FORM_SHIFT)
        .or(scope.getByLabel(/turno/i))
        .first()
    : page.getByTestId(TEST_IDS.ALUNO_FORM_SHIFT);

  if (updates.name !== undefined) {
    await nameInput.fill(updates.name);
  }
  if (updates.enrollment !== undefined) {
    await enrollmentInput.fill(updates.enrollment);
  }
  if (updates.className !== undefined) {
    await classInput.fill(updates.className);
  }
  if (updates.shift !== undefined) {
    await shiftSelect.selectOption(updates.shift);
  }

  const saveBtn = hasDialog
    ? scope
        .getByTestId(TEST_IDS.ALUNO_SAVE_BTN)
        .or(scope.getByRole('button', { name: /salvar|atualizar|confirmar/i }))
        .first()
    : page.getByTestId(TEST_IDS.ALUNO_SAVE_BTN);
  if (await saveBtn.isEnabled()) {
    await saveBtn.click();
  }
}

async function toggleAlunoActive(
  page: Page,
  enrollment: string,
  target: 'deactivate' | 'reactivate',
): Promise<void> {
  const row = findAlunoRow(page, enrollment);
  await expect(row).toBeVisible();
  const pattern =
    target === 'deactivate'
      ? /desativar|inativar|desabilitar/i
      : /ativar|reativar|habilitar/i;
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

  const toggleBtn = row.locator('button').filter({ hasText: /ativo|inativo/i }).first();
  await expect(toggleBtn).toBeVisible();
  await toggleBtn.click();
}

async function deleteAlunoViaRow(page: Page, enrollment: string): Promise<void> {
  const dialogHandler = async (dialog: { accept: () => Promise<void> }): Promise<void> => {
    await dialog.accept();
  };
  page.on('dialog', dialogHandler);
  try {
    const row = findAlunoRow(page, enrollment);
    await expect(row).toBeVisible();
    await clickRowAction(row, /excluir|remover|apagar|deletar/i);

    const confirmModalBtn = page
      .locator('[role="dialog"], [role="alertdialog"]')
      .getByRole('button', { name: /confirmar|excluir|remover|sim/i })
      .first();
    if (
      (await confirmModalBtn.count()) > 0 &&
      (await confirmModalBtn.isVisible())
    ) {
      await confirmModalBtn.click();
    }
  } finally {
    page.off('dialog', dialogHandler);
  }
}

async function searchAlunosRoster(page: Page, query: string): Promise<void> {
  const formExclusion = `:not([data-testid="${TEST_IDS.ALUNO_FORM_NAME}"]):not([data-testid="${TEST_IDS.ALUNO_FORM_ENROLLMENT}"]):not([data-testid="${TEST_IDS.ALUNO_FORM_CLASS}"])`;
  const searchInput = page
    .locator(
      `input[type="search"]${formExclusion}, input[placeholder*="buscar" i]${formExclusion}, input[placeholder*="pesquisar" i]${formExclusion}, input[placeholder*="filtrar" i]${formExclusion}, input[aria-label*="buscar" i]${formExclusion}, input[aria-label*="pesquisar" i]${formExclusion}`,
    )
    .first();
  await expect(searchInput).toBeVisible();
  await searchInput.fill(query);
}

async function filterAlunosByShift(
  page: Page,
  shiftValue: 'todos' | Shift,
): Promise<void> {
  const select = page
    .locator(`select:not([data-testid="${TEST_IDS.ALUNO_FORM_SHIFT}"])`)
    .filter({ has: page.locator('option[value="todos"]') })
    .filter({ has: page.locator('option[value="manha"]') })
    .first();

  if ((await select.count()) > 0 && (await select.isVisible())) {
    await select.selectOption(shiftValue);
    return;
  }

  const labelMap: Record<'todos' | Shift, RegExp> = {
    todos: /^todos$/i,
    manha: /^manh[ãa]$/i,
    tarde: /^tarde$/i,
    integral: /^integral$/i,
  };
  const chip = page
    .getByRole('button', { name: labelMap[shiftValue] })
    .first();
  await expect(chip).toBeVisible();
  await chip.click();
}

async function filterAlunosByBiometrics(
  page: Page,
  mode: 'all' | 'with' | 'without',
): Promise<void> {
  const selects = page.locator(
    `select:not([data-testid="${TEST_IDS.ALUNO_FORM_SHIFT}"])`,
  );
  const count = await selects.count();
  for (let i = 0; i < count; i += 1) {
    const sel = selects.nth(i);
    const optionTexts = await sel.locator('option').allInnerTexts();
    const joined = optionTexts.join(' ').toLowerCase();
    if (joined.includes('biometria') || joined.includes('facial')) {
      const targetRegex =
        mode === 'all'
          ? /todos|todas/i
          : mode === 'with'
            ? /com biometria|cadastrada/i
            : /sem biometria/i;
      const matchedLabel = optionTexts.find((t) => targetRegex.test(t));
      if (matchedLabel) {
        await sel.selectOption({ label: matchedLabel });
        return;
      }
    }
  }

  const btnRegex =
    mode === 'all'
      ? /todas|todos/i
      : mode === 'with'
        ? /com biometria/i
        : /sem biometria/i;
  const btn = page.getByRole('button', { name: btnRegex }).first();
  await expect(btn).toBeVisible();
  await btn.click();
}

async function attemptInvalidImportViaUi(
  page: Page,
  rawJson: string,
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
    await modeControl.selectOption('replace');
  }

  const confirmBtn = page.getByTestId(TEST_IDS.DADOS_IMPORT_CONFIRM);
  if (await confirmBtn.isEnabled()) {
    await confirmBtn.click();
    await expect(page.locator('body')).toContainText(
      /inválid|erro|128|duplicad|turno|finito|versão|esquema|schema|falha|número/i,
    );
  } else {
    await expect(confirmBtn).toBeDisabled();
  }
}

test.describe('Students & Shifts — Tier 2 BVA & Negative (F-11..F-15)', () => {
  test('[F-11][Tier 2] preserves historical Cozinha snapshots when student is deactivated', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-snap-501',
      name: 'Otavio Prado',
      enrollment: '2026-501',
      className: '7º Ano C',
      shift: 'manha',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [student] } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-501', 'Otavio Prado');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await navigateOpenRoute(page, ROUTES.alunos);
    await toggleAlunoActive(page, '2026-501', 'deactivate');
    await expect
      .poll(async () => (await readIdbStores(page)).students[0]?.active)
      .toBe(false);

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
    await expect(page.getByTestId(TEST_IDS.COZINHA_ROSTER_LIST)).toContainText(
      'Otavio Prado',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SEARCH_INPUT).fill('2026-501');
    await expect(
      page.getByTestId(TEST_IDS.PORTARIA_SEARCH_RESULTS),
    ).not.toContainText('Otavio Prado');

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await page.getByTestId(TEST_IDS.REFEITORIO_SEARCH_INPUT).fill('2026-501');
    await expect(
      page.getByTestId(TEST_IDS.REFEITORIO_SEARCH_RESULTS),
    ).not.toContainText('Otavio Prado');
  });

  test('[F-11][Tier 2] handles deactivate -> reactivate -> edit sequence without duplicating student', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.alunos);
    await createStudentViaUi(page, {
      name: 'Patricia Gomes',
      enrollment: '2026-502',
      className: '6º Ano A',
      shift: 'manha',
    });

    await toggleAlunoActive(page, '2026-502', 'deactivate');
    await expect
      .poll(async () => (await readIdbStores(page)).students[0]?.active)
      .toBe(false);

    await toggleAlunoActive(page, '2026-502', 'reactivate');
    await expect
      .poll(async () => (await readIdbStores(page)).students[0]?.active)
      .toBe(true);

    await editAlunoViaRow(page, '2026-502', {
      className: '6º Ano D',
    });

    await expect(page.getByTestId(TEST_IDS.ALUNOS_LIST)).toContainText(
      '6º Ano D',
    );
    const { students } = await readIdbStores(page);
    expect(students).toHaveLength(1);
    expect(students[0]!.active).toBe(true);
    expect(students[0]!.className).toBe('6º Ano D');
  });

  test('[F-11][Tier 2] keeps descriptors as empty array [] across create and metadata edit', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.alunos);
    await createStudentViaUi(page, {
      name: 'Vinicius Melo',
      enrollment: '2026-503',
      className: '8º Ano A',
      shift: 'tarde',
    });

    await editAlunoViaRow(page, '2026-503', {
      name: 'Vinicius Melo Jr',
    });
    await expect(page.getByTestId(TEST_IDS.ALUNOS_LIST)).toContainText(
      'Vinicius Melo Jr',
    );

    await page.reload({ waitUntil: 'domcontentloaded' });
    const { students } = await readIdbStores(page);
    expect(students).toHaveLength(1);
    expect(students[0]!.name).toBe('Vinicius Melo Jr');
    expect(Array.isArray(students[0]!.descriptors)).toBe(true);
    expect(students[0]!.descriptors).toEqual([]);
  });

  test('[F-11][Tier 2] allows recreating a deleted student enrollment', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.alunos);
    await createStudentViaUi(page, {
      name: 'Aluno Antigo',
      enrollment: '2026-REUSE-1',
      className: '5º Ano A',
      shift: 'manha',
    });

    await deleteAlunoViaRow(page, '2026-REUSE-1');
    await expect(page.getByTestId(TEST_IDS.ALUNOS_LIST)).not.toContainText(
      '2026-REUSE-1',
    );

    await createStudentViaUi(page, {
      name: 'Aluno Novo',
      enrollment: '2026-REUSE-1',
      className: '5º Ano B',
      shift: 'tarde',
    });

    const { students } = await readIdbStores(page);
    expect(students).toHaveLength(1);
    expect(students[0]!.name).toBe('Aluno Novo');
    expect(students[0]!.enrollment).toBe('2026-REUSE-1');
  });

  test('[F-11][Tier 2] preserves pt-BR diacritics, hyphens, and apostrophes in name and className', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.alunos);
    const specialName = "João-Pedro D'Ávila Çetin";
    const specialClass = '1º Ano — Turma Única';

    await createStudentViaUi(page, {
      name: specialName,
      enrollment: '2026-505',
      className: specialClass,
      shift: 'integral',
    });

    await page.reload({ waitUntil: 'domcontentloaded' });
    const list = page.getByTestId(TEST_IDS.ALUNOS_LIST);
    await expect(list).toContainText(specialName);
    await expect(list).toContainText(specialClass);

    const { students } = await readIdbStores(page);
    expect(students).toHaveLength(1);
    expect(students[0]!.name).toBe(specialName);
    expect(students[0]!.className).toBe(specialClass);
    expect(students[0]!.nameNormalized).toBe("joao-pedro d'avila cetin");
  });

  test('[F-12][Tier 2] rejects whitespace-only name and whitespace-only enrollment', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.alunos);

    await page.getByTestId(TEST_IDS.ALUNO_FORM_NAME).fill('   ');
    await page.getByTestId(TEST_IDS.ALUNO_FORM_ENROLLMENT).fill('2026-WS-1');
    await page.getByTestId(TEST_IDS.ALUNO_FORM_CLASS).fill('5º Ano A');
    await page.getByTestId(TEST_IDS.ALUNO_FORM_SHIFT).selectOption('manha');
    const saveBtn = page.getByTestId(TEST_IDS.ALUNO_SAVE_BTN);
    if (await saveBtn.isEnabled()) {
      await saveBtn.click();
    }
    expect((await readIdbStores(page)).students).toHaveLength(0);

    await page.getByTestId(TEST_IDS.ALUNO_FORM_NAME).fill('Nome Valido');
    await page.getByTestId(TEST_IDS.ALUNO_FORM_ENROLLMENT).fill('  \t  ');
    if (await saveBtn.isEnabled()) {
      await saveBtn.click();
    }
    expect((await readIdbStores(page)).students).toHaveLength(0);
  });

  test('[F-12][Tier 2] rejects case/whitespace-collapsed duplicate enrollmentNormalized on create and edit', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.alunos);
    await createStudentViaUi(page, {
      name: 'Aluno Original',
      enrollment: '2026  MAT  001',
      className: '5º Ano A',
      shift: 'manha',
    });

    await createStudentViaUi(page, {
      name: 'Aluno Duplicado',
      enrollment: '  2026\tmat\n001  ',
      className: '5º Ano B',
      shift: 'tarde',
      expectSuccess: false,
    });
    expect((await readIdbStores(page)).students).toHaveLength(1);

    await createStudentViaUi(page, {
      name: 'Segundo Aluno',
      enrollment: '2026-MAT-002',
      className: '6º Ano A',
      shift: 'tarde',
    });
    expect((await readIdbStores(page)).students).toHaveLength(2);

    await editAlunoViaRow(page, '2026-MAT-002', {
      enrollment: '  2026 mat 001  ',
    });

    const { students } = await readIdbStores(page);
    expect(students).toHaveLength(2);
    const second = students.find((st) => st.name === 'Segundo Aluno');
    expect(second?.enrollment).toBe('2026-MAT-002');
  });

  test('[F-12][Tier 2] rejects off-by-one and half-length descriptors (64-d, 127-d, 129-d) in backup', async ({
    page,
  }) => {
    const baseline = makeSyntheticStudent({
      id: 'stu-base-dim',
      name: 'Baseline Valida',
      enrollment: '2026-BASE-DIM',
      descriptors: [makeSyntheticDescriptor(5)],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [baseline] } }),
      'replace',
    );
    await expect
      .poll(async () => (await readIdbStores(page)).students.length)
      .toBe(1);

    await attemptInvalidImportViaUi(
      page,
      makeInvalidBackupJson('non_128d_descriptor'),
    );

    for (const badDim of [127, 129]) {
      const badStudent = makeSyntheticStudent({
        id: `stu-bad-${badDim}`,
        enrollment: `2026-BAD-${badDim}`,
        descriptors: [new Array<number>(badDim).fill(0.08)],
      });
      await attemptInvalidImportViaUi(
        page,
        JSON.stringify(makeBackupPayloadV1({ data: { students: [badStudent] } })),
      );
    }

    const { students } = await readIdbStores(page);
    expect(students).toHaveLength(1);
    expect(students[0]!.id).toBe('stu-base-dim');
  });

  test('[F-12][Tier 2] rejects non-finite (null) and Float32Array object-map descriptors', async ({
    page,
  }) => {
    const baseline = makeSyntheticStudent({
      id: 'stu-base-fin',
      name: 'Baseline Finita',
      enrollment: '2026-BASE-FIN',
      descriptors: [makeSyntheticDescriptor(6)],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [baseline] } }),
      'replace',
    );
    await expect
      .poll(async () => (await readIdbStores(page)).students.length)
      .toBe(1);

    await attemptInvalidImportViaUi(
      page,
      makeInvalidBackupJson('non_finite_descriptor'),
    );
    await attemptInvalidImportViaUi(
      page,
      makeInvalidBackupJson('float32_object_map_descriptor'),
    );

    const { students } = await readIdbStores(page);
    expect(students).toHaveLength(1);
    expect(students[0]!.id).toBe('stu-base-fin');
  });

  test('[F-12][Tier 2] rejects invalid shift enum and duplicate enrollmentNormalized in backup payload', async ({
    page,
  }) => {
    const baseline = makeSyntheticStudent({
      id: 'stu-base-enum',
      name: 'Baseline Turno',
      enrollment: '2026-BASE-ENUM',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [baseline] } }),
      'replace',
    );
    await expect
      .poll(async () => (await readIdbStores(page)).students.length)
      .toBe(1);

    const badShiftPayload = makeBackupPayloadV1({
      data: {
        students: [
          makeSyntheticStudent({
            id: 'stu-bad-shift',
            enrollment: '2026-BAD-SHIFT',
            shift: 'noite' as unknown as Shift,
            descriptors: [],
          }),
        ],
      },
    });
    await attemptInvalidImportViaUi(page, JSON.stringify(badShiftPayload));

    const dupEnrollmentPayload = makeBackupPayloadV1({
      data: {
        students: [
          makeSyntheticStudent({
            id: 'stu-dup-1',
            name: 'Dup Um',
            enrollment: '2026-DUP',
            descriptors: [],
          }),
          makeSyntheticStudent({
            id: 'stu-dup-2',
            name: 'Dup Dois',
            enrollment: '  2026-dup  ',
            descriptors: [],
          }),
        ],
      },
    });
    await attemptInvalidImportViaUi(
      page,
      JSON.stringify(dupEnrollmentPayload),
    );

    const { students } = await readIdbStores(page);
    expect(students).toHaveLength(1);
    expect(students[0]!.id).toBe('stu-base-enum');
  });

  test('[F-13][Tier 2] matches NFD combining diacritics and extra whitespace in search', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-nfd-1',
      name: 'Conceição Araújo',
      enrollment: '2026-NFD-1',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [student] } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.alunos);
    const list = page.getByTestId(TEST_IDS.ALUNOS_LIST);

    for (const q of ['conceicao', 'Concei\u0063\u0327a\u0303o', '  araujo  ']) {
      await searchAlunosRoster(page, q);
      await expect(list).toContainText('Conceição Araújo');
    }

    await navigateOpenRoute(page, ROUTES.portaria);
    for (const q of ['conceicao', 'Concei\u0063\u0327a\u0303o', '  araujo  ']) {
      await page.getByTestId(TEST_IDS.PORTARIA_SEARCH_INPUT).fill(q);
      await expect(
        page.getByTestId(TEST_IDS.PORTARIA_SEARCH_RESULTS),
      ).toContainText('Conceição Araújo');
    }
  });

  test('[F-13][Tier 2] handles whitespace-only and non-matching queries cleanly', async ({
    page,
  }) => {
    const studentsSeed = [
      makeSyntheticStudent({
        id: 'stu-emp-1',
        name: 'Amanda Leal',
        enrollment: '2026-EMP-1',
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-emp-2',
        name: 'Bernardo Cruz',
        enrollment: '2026-EMP-2',
        descriptors: [],
      }),
    ];
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: studentsSeed } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    const portariaInput = page.getByTestId(TEST_IDS.PORTARIA_SEARCH_INPUT);
    const portariaResults = page.getByTestId(TEST_IDS.PORTARIA_SEARCH_RESULTS);

    await portariaInput.fill('   ');
    await expect(portariaResults).not.toContainText('Amanda Leal');
    await expect(portariaResults).not.toContainText('Bernardo Cruz');

    await portariaInput.fill('ZZZZ-999');
    await expect(portariaResults).not.toContainText('Amanda Leal');
    await expect(portariaResults).not.toContainText('Bernardo Cruz');

    await navigateOpenRoute(page, ROUTES.alunos);
    const alunosList = page.getByTestId(TEST_IDS.ALUNOS_LIST);
    await searchAlunosRoster(page, 'ZZZZ-999');
    await expect(alunosList).not.toContainText('Amanda Leal');
    await expect(alunosList).not.toContainText('Bernardo Cruz');

    await searchAlunosRoster(page, '');
    await expect(alunosList).toContainText('Amanda Leal');
    await expect(alunosList).toContainText('Bernardo Cruz');
  });

  test('[F-13][Tier 2] excludes inactive students from Portaria and Refeitorio even on exact enrollment', async ({
    page,
  }) => {
    const activeStudent = makeSyntheticStudent({
      id: 'stu-act-1',
      name: 'Ativa Presente',
      enrollment: '2026-ACT-1',
      active: true,
      descriptors: [],
    });
    const inactiveStudent = makeSyntheticStudent({
      id: 'stu-ina-1',
      name: 'Inativa Oculta',
      enrollment: '2026-INA-1',
      active: false,
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [activeStudent, inactiveStudent] } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SEARCH_INPUT).fill('2026-INA-1');
    await expect(
      page.getByTestId(TEST_IDS.PORTARIA_SEARCH_RESULTS),
    ).not.toContainText('Inativa Oculta');

    await searchAndSelectStudent(page, 'portaria', '2026-ACT-1', 'Ativa Presente');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await page.getByTestId(TEST_IDS.REFEITORIO_SEARCH_INPUT).fill('2026-INA-1');
    await expect(
      page.getByTestId(TEST_IDS.REFEITORIO_SEARCH_RESULTS),
    ).not.toContainText('Inativa Oculta');

    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-ACT-1',
      'Ativa Presente',
    );
    await expect(
      page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP),
    ).toBeVisible();
  });

  test('[F-13][Tier 2] handles 1-char query and multi-space multi-word query', async ({
    page,
  }) => {
    const studentsSeed = [
      makeSyntheticStudent({
        id: 'stu-q-1',
        name: 'Ana Beatriz',
        enrollment: '2026-Q-1',
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-q-2',
        name: 'Daniela Souza',
        enrollment: '2026-Q-2',
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-q-3',
        name: 'Marcos Silva',
        enrollment: '2026-Q-3',
        descriptors: [],
      }),
    ];
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: studentsSeed } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.alunos);
    const list = page.getByTestId(TEST_IDS.ALUNOS_LIST);

    await searchAlunosRoster(page, 'z');
    await expect(list).toContainText('Ana Beatriz');
    await expect(list).toContainText('Daniela Souza');
    await expect(list).not.toContainText('Marcos Silva');

    await searchAlunosRoster(page, '  ana   beatriz  ');
    await expect(list).toContainText('Ana Beatriz');
    await expect(list).not.toContainText('Daniela Souza');
    await expect(list).not.toContainText('Marcos Silva');
  });

  test('[F-13][Tier 2] yields empty intersection on conflicting combined filters and recovers on reset', async ({
    page,
  }) => {
    const studentsSeed = [
      makeSyntheticStudent({
        id: 'stu-intsec-1',
        name: 'Manha Bio',
        enrollment: '2026-IS-1',
        shift: 'manha',
        descriptors: [makeSyntheticDescriptor(71)],
      }),
      makeSyntheticStudent({
        id: 'stu-intsec-2',
        name: 'Tarde Sem Bio',
        enrollment: '2026-IS-2',
        shift: 'tarde',
        descriptors: [],
      }),
    ];
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: studentsSeed } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.alunos);
    const list = page.getByTestId(TEST_IDS.ALUNOS_LIST);

    await filterAlunosByShift(page, 'manha');
    await filterAlunosByBiometrics(page, 'without');
    await expect(list).not.toContainText('Manha Bio');
    await expect(list).not.toContainText('Tarde Sem Bio');

    await filterAlunosByShift(page, 'todos');
    await filterAlunosByBiometrics(page, 'all');
    await expect(list).toContainText('Manha Bio');
    await expect(list).toContainText('Tarde Sem Bio');
  });

  test('[F-14][Tier 2] keeps local date at 21:00:01 BRT (just past UTC midnight 00:00:01Z)', async ({
    page,
  }) => {
    await page.clock.setFixedTime('2026-11-18T00:00:01.000Z');
    const student = makeSyntheticStudent({
      id: 'stu-210001',
      name: 'Aluno 21h',
      enrollment: '2026-21H',
      shift: 'manha',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [student] } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expect(page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT)).toHaveValue(
      '2026-11-17',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-21H', 'Aluno 21h');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    const { attendances } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(attendances[0]!.date).toBe('2026-11-17');
  });

  test('[F-14][Tier 2] keeps local date at 23:59:59 BRT (1s before local midnight, 02:59:59Z)', async ({
    page,
  }) => {
    await page.clock.setFixedTime('2026-11-18T02:59:59.000Z');
    const student = makeSyntheticStudent({
      id: 'stu-235959',
      name: 'Aluno 23h59',
      enrollment: '2026-2359',
      shift: 'tarde',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [student] } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-2359', 'Aluno 23h59');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    const { attendances } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(attendances[0]!.date).toBe('2026-11-17');

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expect(page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT)).toHaveValue(
      '2026-11-17',
    );
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
  });

  test('[F-14][Tier 2] rolls over at 00:00:00 BRT midnight allowing fresh check-in on new date', async ({
    page,
  }) => {
    await page.clock.setFixedTime('2026-11-18T02:59:59.000Z');
    const student = makeSyntheticStudent({
      id: 'stu-rollover',
      name: 'Aluno Meia Noite',
      enrollment: '2026-MN-1',
      shift: 'manha',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [student] } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-MN-1',
      'Aluno Meia Noite',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await page.clock.setFixedTime('2026-11-18T03:00:00.000Z');
    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-MN-1',
      'Aluno Meia Noite',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_NO).click();

    const { attendances } = await readIdbStores(page);
    expect(attendances).toHaveLength(2);
    expect(attendances.map((a) => a.date).sort()).toEqual([
      '2026-11-17',
      '2026-11-18',
    ]);
  });

  test('[F-14][Tier 2] keeps Dec 31 23:30 BRT in previous year (2026-12-31 vs 2027-01-01 UTC)', async ({
    page,
  }) => {
    await page.clock.setFixedTime('2027-01-01T02:30:00.000Z');
    const student = makeSyntheticStudent({
      id: 'stu-ny-1',
      name: 'Aluno Reveillon',
      enrollment: '2026-NY-1',
      shift: 'manha',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [student] } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expect(page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT)).toHaveValue(
      '2026-12-31',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-NY-1', 'Aluno Reveillon');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    const { attendances } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(attendances[0]!.date).toBe('2026-12-31');
  });

  test('[F-14][Tier 2] formats leap day Feb 29 BRT and Jan 1 00:05 BRT accurately', async ({
    page,
  }) => {
    await page.clock.setFixedTime('2024-03-01T02:30:00.000Z');
    await navigateOpenRoute(page, ROUTES.cozinha);
    await expect(page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT)).toHaveValue(
      '2024-02-29',
    );

    await page.clock.setFixedTime('2026-01-01T03:05:00.000Z');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT)).toHaveValue(
      '2026-01-01',
    );
  });

  test('[F-15][Tier 2] emits crossShiftWarning for all 4 non-integral mismatch pairs', async ({
    page,
  }) => {
    const manhaStudent = makeSyntheticStudent({
      id: 'stu-mm-m',
      name: 'Estudante Manha',
      enrollment: '2026-MM-M',
      shift: 'manha',
      descriptors: [],
    });
    const tardeStudent = makeSyntheticStudent({
      id: 'stu-mm-t',
      name: 'Estudante Tarde',
      enrollment: '2026-MM-T',
      shift: 'tarde',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [manhaStudent, tardeStudent] } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    const shiftSelect = page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT);
    const banner = page.getByTestId(TEST_IDS.PORTARIA_STATUS_BANNER);

    const pairs: Array<{
      student: Student;
      mode: Shift;
      expectedLabels: [RegExp, RegExp];
    }> = [
      {
        student: manhaStudent,
        mode: 'tarde',
        expectedLabels: [/Manhã/i, /Tarde/i],
      },
      {
        student: tardeStudent,
        mode: 'manha',
        expectedLabels: [/Tarde/i, /Manhã/i],
      },
      {
        student: manhaStudent,
        mode: 'integral',
        expectedLabels: [/Manhã/i, /Integral/i],
      },
      {
        student: tardeStudent,
        mode: 'integral',
        expectedLabels: [/Tarde/i, /Integral/i],
      },
    ];

    for (const pair of pairs) {
      await shiftSelect.selectOption(pair.mode);
      await searchAndSelectStudent(
        page,
        'portaria',
        pair.student.enrollment,
        pair.student.name,
      );
      await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
      await expect(banner).toBeVisible();
      await expect(banner).toContainText(/turno/i);
      await expect(banner).toContainText(pair.expectedLabels[0]);
      await expect(banner).toContainText(pair.expectedLabels[1]);
    }

    const { attendances } = await readIdbStores(page);
    expect(attendances).toHaveLength(4);
    expect(
      attendances.map((a) => `${a.studentShiftSnapshot}->${a.shift}`).sort(),
    ).toEqual([
      'manha->integral',
      'manha->tarde',
      'tarde->integral',
      'tarde->manha',
    ]);
  });

  test('[F-15][Tier 2] permits same non-integral student in manha and tarde on same day without key collision', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-dual-shift',
      name: 'Aluno Dois Turnos',
      enrollment: '2026-DUAL-1',
      shift: 'manha',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [student] } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('manha');
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-DUAL-1',
      'Aluno Dois Turnos',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('tarde');
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-DUAL-1',
      'Aluno Dois Turnos',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_NO).click();

    const { attendances } = await readIdbStores(page);
    expect(attendances).toHaveLength(2);
    expect(attendances.map((a) => a.shift).sort()).toEqual(['manha', 'tarde']);
  });

  test('[F-15][Tier 2] auto mode does NOT apply a 12:00 cutoff for manha student at 15:00 BRT', async ({
    page,
  }) => {
    await page.clock.setFixedTime('2026-11-17T18:00:00.000Z');
    const student = makeSyntheticStudent({
      id: 'stu-nocutoff',
      name: 'Manha As 15h',
      enrollment: '2026-15H',
      shift: 'manha',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [student] } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('auto');
    await searchAndSelectStudent(page, 'portaria', '2026-15H', 'Manha As 15h');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await expect(page.getByTestId(TEST_IDS.PORTARIA_STATUS_BANNER)).not.toContainText(
      /mas a operação está no turno/i,
    );
    const { attendances } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(attendances[0]!.shift).toBe('manha');
  });

  test('[F-15][Tier 2] Refeitorio integral fallback prevents double pickup across afternoon and morning modes', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-int-nodbl',
      name: 'Integral Unico Lanche',
      enrollment: '2026-INT-ND',
      shift: 'integral',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [student] } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('auto');
    await searchAndSelectStudent(
      page,
      'portaria',
      '2026-INT-ND',
      'Integral Unico Lanche',
    );
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await page.getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT).selectOption('tarde');
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-INT-ND',
      'Integral Unico Lanche',
    );
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
    await assertStatusBannerContains(page, 'refeitorio', /entregue|confirmad/i);

    await page.getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT).selectOption('manha');
    await searchAndSelectStudent(
      page,
      'refeitorio',
      '2026-INT-ND',
      'Integral Unico Lanche',
    );

    const confirmBtn = page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP);
    if (await confirmBtn.isVisible()) {
      if (await confirmBtn.isEnabled()) {
        await confirmBtn.click();
      } else {
        await expect(confirmBtn).toBeDisabled();
      }
    }
    await assertStatusBannerContains(
      page,
      'refeitorio',
      /já (retirou|entregue|recebeu)|bloquead/i,
    );

    const { snacks } = await readIdbStores(page);
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.status).toBe('delivered');
  });

  test('[F-15][Tier 2] applies persisted defaultShiftMode setting to Portaria and Refeitorio', async ({
    page,
  }) => {
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({
        data: {
          settings: {
            defaultShiftMode: 'tarde',
          },
        },
      }),
      'replace',
    );
    await page.reload({ waitUntil: 'domcontentloaded' });

    await navigateOpenRoute(page, ROUTES.portaria);
    await expect(page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)).toHaveValue(
      'tarde',
    );

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await expect(
      page.getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT),
    ).toHaveValue('tarde');
  });
});
