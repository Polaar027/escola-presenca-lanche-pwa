import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  makeBackupPayloadV1,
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
  await saveBtn.click();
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

async function filterAlunosByClass(
  page: Page,
  className: string,
): Promise<void> {
  const select = page
    .locator(
      `select:not([data-testid="${TEST_IDS.ALUNO_FORM_SHIFT}"]):not([data-testid="${TEST_IDS.PORTARIA_SHIFT_SELECT}"])`,
    )
    .filter({ has: page.locator(`option`, { hasText: className }) })
    .first();
  if ((await select.count()) > 0 && (await select.isVisible())) {
    await select.selectOption({ label: className });
    return;
  }

  const labeledInput = page
    .locator(`input:not([data-testid="${TEST_IDS.ALUNO_FORM_CLASS}"])`)
    .and(page.getByLabel(/turma/i))
    .first();
  await expect(labeledInput).toBeVisible();
  await labeledInput.fill(className);
}

async function filterAlunosByActive(
  page: Page,
  status: 'all' | 'active' | 'inactive',
): Promise<void> {
  const optionValues: Record<'all' | 'active' | 'inactive', string[]> = {
    all: ['todos', 'all'],
    active: ['ativos', 'active', 'true'],
    inactive: ['inativos', 'inactive', 'false'],
  };

  const selects = page.locator(
    `select:not([data-testid="${TEST_IDS.ALUNO_FORM_SHIFT}"])`,
  );
  const count = await selects.count();
  for (let i = 0; i < count; i += 1) {
    const sel = selects.nth(i);
    const optionTexts = await sel.locator('option').allInnerTexts();
    const joined = optionTexts.join(' ').toLowerCase();
    if (joined.includes('ativ') && joined.includes('inativ')) {
      for (const val of optionValues[status]) {
        if ((await sel.locator(`option[value="${val}"]`).count()) > 0) {
          await sel.selectOption(val);
          return;
        }
      }
      const labelRegex =
        status === 'all'
          ? /todos/i
          : status === 'active'
            ? /^ativos?$/i
            : /^inativos?$/i;
      await sel.selectOption({
        label: optionTexts.find((t) => labelRegex.test(t.trim())) ?? optionTexts[0]!,
      });
      return;
    }
  }

  const btnRegex =
    status === 'all'
      ? /todos/i
      : status === 'active'
        ? /^ativos?$/i
        : /^inativos?$/i;
  const btn = page.getByRole('button', { name: btnRegex }).first();
  await expect(btn).toBeVisible();
  await btn.click();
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

test.describe('Students & Shifts — Tier 1 (F-11..F-15)', () => {
  test('[F-11][Tier 1] creates student with 0 biometrics and persists across reload', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.alunos);
    await createStudentViaUi(page, {
      name: 'Lucas Ferreira',
      enrollment: '2026-101',
      className: '5º Ano A',
      shift: 'manha',
    });

    const list = page.getByTestId(TEST_IDS.ALUNOS_LIST);
    await expect(list).toContainText('Lucas Ferreira');
    await expect(list).toContainText('2026-101');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(list).toContainText('Lucas Ferreira');
    await expect(list).toContainText('2026-101');

    const { students } = await readIdbStores(page);
    expect(students).toHaveLength(1);
    expect(students[0]!.name).toBe('Lucas Ferreira');
    expect(students[0]!.nameNormalized).toBe('lucas ferreira');
    expect(students[0]!.enrollmentNormalized).toBe('2026-101');
    expect(students[0]!.descriptors).toEqual([]);
    expect(students[0]!.active).toBe(true);
  });

  test('[F-11][Tier 1] lists students across manha, tarde, and integral shifts', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.alunos);
    await createStudentViaUi(page, {
      name: 'Alice Rocha',
      enrollment: '2026-111',
      className: '1º Ano A',
      shift: 'manha',
    });
    await createStudentViaUi(page, {
      name: 'Bruno Martins',
      enrollment: '2026-112',
      className: '2º Ano B',
      shift: 'tarde',
    });
    await createStudentViaUi(page, {
      name: 'Camila Dias',
      enrollment: '2026-113',
      className: '3º Ano C',
      shift: 'integral',
    });

    const list = page.getByTestId(TEST_IDS.ALUNOS_LIST);
    await expect(list).toContainText('2026-111');
    await expect(list).toContainText('1º Ano A');
    await expect(list).toContainText('Manhã');
    await expect(list).toContainText('2026-112');
    await expect(list).toContainText('2º Ano B');
    await expect(list).toContainText('Tarde');
    await expect(list).toContainText('2026-113');
    await expect(list).toContainText('3º Ano C');
    await expect(list).toContainText('Integral');
  });

  test('[F-11][Tier 1] edits student name, className, and shift and persists update', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.alunos);
    await createStudentViaUi(page, {
      name: 'Mariana Costa',
      enrollment: '2026-102',
      className: '5º Ano A',
      shift: 'manha',
    });

    await editAlunoViaRow(page, '2026-102', {
      name: 'Mariana Costa Silva',
      className: '5º Ano B',
      shift: 'tarde',
    });

    const list = page.getByTestId(TEST_IDS.ALUNOS_LIST);
    await expect(list).toContainText('Mariana Costa Silva');
    await expect(list).toContainText('5º Ano B');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(list).toContainText('Mariana Costa Silva');
    await expect(list).toContainText('5º Ano B');

    const { students } = await readIdbStores(page);
    expect(students).toHaveLength(1);
    expect(students[0]!.name).toBe('Mariana Costa Silva');
    expect(students[0]!.nameNormalized).toBe('mariana costa silva');
    expect(students[0]!.className).toBe('5º Ano B');
    expect(students[0]!.shift).toBe('tarde');
  });

  test('[F-11][Tier 1] deactivates and reactivates student via soft activation toggle', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.alunos);
    await createStudentViaUi(page, {
      name: 'Helena Ribeiro',
      enrollment: '2026-103',
      className: '4º Ano A',
      shift: 'manha',
    });

    await toggleAlunoActive(page, '2026-103', 'deactivate');
    await expect
      .poll(async () => (await readIdbStores(page)).students[0]?.active)
      .toBe(false);
    await expect(page.getByTestId(TEST_IDS.ALUNOS_LIST)).toContainText(
      '2026-103',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SEARCH_INPUT).fill('2026-103');
    await expect(
      page.getByTestId(TEST_IDS.PORTARIA_SEARCH_RESULTS),
    ).not.toContainText('Helena Ribeiro');

    await navigateOpenRoute(page, ROUTES.alunos);
    await toggleAlunoActive(page, '2026-103', 'reactivate');
    await expect
      .poll(async () => (await readIdbStores(page)).students[0]?.active)
      .toBe(true);

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-103', 'Helena Ribeiro');
    await expect(page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES)).toBeVisible();
  });

  test('[F-11][Tier 1] deletes student from roster and removes from IndexedDB', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.alunos);
    await createStudentViaUi(page, {
      name: 'Gabriel Alves',
      enrollment: '2026-104',
      className: '6º Ano A',
      shift: 'manha',
    });
    await createStudentViaUi(page, {
      name: 'Sofia Mendes',
      enrollment: '2026-105',
      className: '6º Ano B',
      shift: 'tarde',
    });

    await deleteAlunoViaRow(page, '2026-104');

    const list = page.getByTestId(TEST_IDS.ALUNOS_LIST);
    await expect(list).not.toContainText('2026-104');
    await expect(list).toContainText('2026-105');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(list).not.toContainText('2026-104');
    await expect(list).toContainText('2026-105');

    const { students } = await readIdbStores(page);
    expect(students).toHaveLength(1);
    expect(students[0]!.enrollment).toBe('2026-105');
  });

  test('[F-12][Tier 1] trims name and normalizes enrollment casing and spacing', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.alunos);
    await createStudentViaUi(page, {
      name: '  Fernanda Oliveira  ',
      enrollment: '  2026-MAT-201  ',
      className: '6º Ano B',
      shift: 'tarde',
    });

    const { students } = await readIdbStores(page);
    expect(students).toHaveLength(1);
    expect(students[0]!.name).toBe('Fernanda Oliveira');
    expect(students[0]!.nameNormalized).toBe('fernanda oliveira');
    expect(students[0]!.enrollmentNormalized).toBe('2026-mat-201');
  });

  test('[F-12][Tier 1] accepts valid 128-d descriptor student via backup import', async ({
    page,
  }) => {
    const descriptor = makeSyntheticDescriptor(11);
    const student = makeSyntheticStudent({
      id: 'stu-128d-1',
      name: 'Rafael Monteiro',
      enrollment: '2026-128D',
      shift: 'manha',
      descriptors: [descriptor],
    });
    const payload = makeBackupPayloadV1({ data: { students: [student] } });

    await importBackupViaUi(page, payload, 'replace');
    await expect
      .poll(async () => (await readIdbStores(page)).students.length)
      .toBe(1);

    await navigateOpenRoute(page, ROUTES.alunos);
    await expect(page.getByTestId(TEST_IDS.ALUNOS_LIST)).toContainText(
      'Rafael Monteiro',
    );

    const { students } = await readIdbStores(page);
    expect(students[0]!.descriptors).toHaveLength(1);
    expect(students[0]!.descriptors[0]).toHaveLength(128);
  });

  test('[F-12][Tier 1] accepts 0, 1, and 3 descriptors across all valid shift enums', async ({
    page,
  }) => {
    const s1 = makeSyntheticStudent({
      id: 'stu-desc-0',
      name: 'Davi Lima',
      enrollment: '2026-D0',
      shift: 'manha',
      descriptors: [],
    });
    const s2 = makeSyntheticStudent({
      id: 'stu-desc-1',
      name: 'Elena Pires',
      enrollment: '2026-D1',
      shift: 'tarde',
      descriptors: [makeSyntheticDescriptor(21)],
    });
    const s3 = makeSyntheticStudent({
      id: 'stu-desc-3',
      name: 'Fabio Teixeira',
      enrollment: '2026-D3',
      shift: 'integral',
      descriptors: [
        makeSyntheticDescriptor(31),
        makeSyntheticDescriptor(32),
        makeSyntheticDescriptor(33),
      ],
    });

    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [s1, s2, s3] } }),
      'replace',
    );
    await expect
      .poll(async () => (await readIdbStores(page)).students.length)
      .toBe(3);

    await navigateOpenRoute(page, ROUTES.alunos);
    const list = page.getByTestId(TEST_IDS.ALUNOS_LIST);
    await expect(list).toContainText('2026-D0');
    await expect(list).toContainText('2026-D1');
    await expect(list).toContainText('2026-D3');

    const { students } = await readIdbStores(page);
    const byId = new Map(students.map((st) => [st.id, st]));
    expect(byId.get('stu-desc-0')?.descriptors).toHaveLength(0);
    expect(byId.get('stu-desc-0')?.shift).toBe('manha');
    expect(byId.get('stu-desc-1')?.descriptors).toHaveLength(1);
    expect(byId.get('stu-desc-1')?.shift).toBe('tarde');
    expect(byId.get('stu-desc-3')?.descriptors).toHaveLength(3);
    expect(byId.get('stu-desc-3')?.shift).toBe('integral');
  });

  test('[F-12][Tier 1] allows editing student while keeping own normalized enrollment', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.alunos);
    await createStudentViaUi(page, {
      name: 'Beatriz Farias',
      enrollment: '2026-MAT-202',
      className: '7º Ano A',
      shift: 'manha',
    });

    await editAlunoViaRow(page, '2026-MAT-202', {
      enrollment: '2026-mat-202',
      className: '8º Ano B',
    });

    const list = page.getByTestId(TEST_IDS.ALUNOS_LIST);
    await expect(list).toContainText('8º Ano B');

    const { students } = await readIdbStores(page);
    expect(students).toHaveLength(1);
    expect(students[0]!.className).toBe('8º Ano B');
    expect(students[0]!.enrollmentNormalized).toBe('2026-mat-202');
  });

  test('[F-12][Tier 1] rejects exact duplicate enrollment on create', async ({
    page,
  }) => {
    await navigateOpenRoute(page, ROUTES.alunos);
    await createStudentViaUi(page, {
      name: 'Caio Barbosa',
      enrollment: '2026-MAT-203',
      className: '7º Ano A',
      shift: 'manha',
    });

    await createStudentViaUi(page, {
      name: 'Igor Nunes',
      enrollment: '2026-MAT-203',
      className: '7º Ano B',
      shift: 'tarde',
      expectSuccess: false,
    });

    await expect(page.getByTestId(TEST_IDS.ALUNOS_LIST)).not.toContainText(
      'Igor Nunes',
    );
    const { students } = await readIdbStores(page);
    expect(students).toHaveLength(1);
    expect(students[0]!.name).toBe('Caio Barbosa');
  });

  test('[F-13][Tier 1] searches /alunos roster ignoring accents and case', async ({
    page,
  }) => {
    const studentsSeed = [
      makeSyntheticStudent({
        id: 'stu-acc-1',
        name: 'José Antônio',
        enrollment: '2026-ACC-1',
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-acc-2',
        name: 'María Eduarda',
        enrollment: '2026-ACC-2',
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-acc-3',
        name: 'Pedro Henrique',
        enrollment: '2026-ACC-3',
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
    await searchAlunosRoster(page, 'jose antonio');
    await expect(list).toContainText('José Antônio');
    await expect(list).not.toContainText('María Eduarda');
    await expect(list).not.toContainText('Pedro Henrique');

    await searchAlunosRoster(page, 'MARIA');
    await expect(list).toContainText('María Eduarda');
    await expect(list).not.toContainText('José Antônio');
    await expect(list).not.toContainText('Pedro Henrique');
  });

  test('[F-13][Tier 1] searches by partial enrollment on /alunos and /portaria', async ({
    page,
  }) => {
    const studentsSeed = [
      makeSyntheticStudent({
        id: 'stu-par-1',
        name: 'Larissa Gomes',
        enrollment: '2026-MAT-304',
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-par-2',
        name: 'Mateus Cardoso',
        enrollment: '2026-MAT-305',
        descriptors: [],
      }),
    ];
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: studentsSeed } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.alunos);
    await searchAlunosRoster(page, 'mat-305');
    const alunosList = page.getByTestId(TEST_IDS.ALUNOS_LIST);
    await expect(alunosList).toContainText('2026-MAT-305');
    await expect(alunosList).not.toContainText('2026-MAT-304');

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SEARCH_INPUT).fill('304');
    const portariaResults = page.getByTestId(TEST_IDS.PORTARIA_SEARCH_RESULTS);
    await expect(portariaResults).toContainText('2026-MAT-304');
    await expect(portariaResults).not.toContainText('2026-MAT-305');
  });

  test('[F-13][Tier 1] filters /alunos roster by shift (manha, tarde, integral, todos)', async ({
    page,
  }) => {
    const studentsSeed = [
      makeSyntheticStudent({
        id: 'stu-sh-1',
        name: 'Aluno Manha',
        enrollment: '2026-SH-1',
        shift: 'manha',
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-sh-2',
        name: 'Aluna Tarde',
        enrollment: '2026-SH-2',
        shift: 'tarde',
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-sh-3',
        name: 'Aluno Integral',
        enrollment: '2026-SH-3',
        shift: 'integral',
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

    await filterAlunosByShift(page, 'tarde');
    await expect(list).toContainText('Aluna Tarde');
    await expect(list).not.toContainText('Aluno Manha');
    await expect(list).not.toContainText('Aluno Integral');

    await filterAlunosByShift(page, 'integral');
    await expect(list).toContainText('Aluno Integral');
    await expect(list).not.toContainText('Aluna Tarde');

    await filterAlunosByShift(page, 'todos');
    await expect(list).toContainText('Aluno Manha');
    await expect(list).toContainText('Aluna Tarde');
    await expect(list).toContainText('Aluno Integral');
  });

  test('[F-13][Tier 1] filters /alunos roster by className and active status', async ({
    page,
  }) => {
    const studentsSeed = [
      makeSyntheticStudent({
        id: 'stu-ca-1',
        name: 'Ativo Turma 5A',
        enrollment: '2026-CA-1',
        className: '5º Ano A',
        active: true,
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-ca-2',
        name: 'Ativo Turma 6B',
        enrollment: '2026-CA-2',
        className: '6º Ano B',
        active: true,
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-ca-3',
        name: 'Inativo Turma 5A',
        enrollment: '2026-CA-3',
        className: '5º Ano A',
        active: false,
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

    await filterAlunosByClass(page, '5º Ano A');
    await expect(list).toContainText('Ativo Turma 5A');
    await expect(list).not.toContainText('Ativo Turma 6B');

    await filterAlunosByActive(page, 'inactive');
    await expect(list).toContainText('Inativo Turma 5A');
    await expect(list).not.toContainText('Ativo Turma 5A');
    await expect(list).not.toContainText('Ativo Turma 6B');

    await filterAlunosByActive(page, 'active');
    await expect(list).toContainText('Ativo Turma 5A');
    await expect(list).not.toContainText('Inativo Turma 5A');
  });

  test('[F-13][Tier 1] filters /alunos roster by biometric status and combined shift', async ({
    page,
  }) => {
    const studentsSeed = [
      makeSyntheticStudent({
        id: 'stu-bio-1',
        name: 'Manha Com Bio',
        enrollment: '2026-BIO-1',
        shift: 'manha',
        descriptors: [makeSyntheticDescriptor(41)],
      }),
      makeSyntheticStudent({
        id: 'stu-bio-2',
        name: 'Manha Sem Bio',
        enrollment: '2026-BIO-2',
        shift: 'manha',
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-bio-3',
        name: 'Tarde Com Bio',
        enrollment: '2026-BIO-3',
        shift: 'tarde',
        descriptors: [makeSyntheticDescriptor(42)],
      }),
    ];
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: studentsSeed } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.alunos);
    const list = page.getByTestId(TEST_IDS.ALUNOS_LIST);

    await filterAlunosByBiometrics(page, 'with');
    await expect(list).toContainText('Manha Com Bio');
    await expect(list).toContainText('Tarde Com Bio');
    await expect(list).not.toContainText('Manha Sem Bio');

    await filterAlunosByShift(page, 'manha');
    await expect(list).toContainText('Manha Com Bio');
    await expect(list).not.toContainText('Tarde Com Bio');
    await expect(list).not.toContainText('Manha Sem Bio');

    await filterAlunosByShift(page, 'todos');
    await filterAlunosByBiometrics(page, 'without');
    await expect(list).toContainText('Manha Sem Bio');
    await expect(list).not.toContainText('Manha Com Bio');
    await expect(list).not.toContainText('Tarde Com Bio');
  });

  test('[F-14][Tier 1] defaults Cozinha date input to local YYYY-MM-DD in daytime BRT', async ({
    page,
  }) => {
    await page.clock.setFixedTime('2026-11-17T15:00:00.000Z');
    await navigateOpenRoute(page, ROUTES.cozinha);
    await expect(page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT)).toHaveValue(
      '2026-11-17',
    );
  });

  test('[F-14][Tier 1] uses local date at 22:30 BRT when UTC is already next day', async ({
    page,
  }) => {
    await page.clock.setFixedTime('2026-11-18T01:30:00.000Z');
    const student = makeSyntheticStudent({
      id: 'stu-brt-2230',
      name: 'Clara Nunes',
      enrollment: '2026-BRT-1',
      shift: 'manha',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [student] } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-BRT-1', 'Clara Nunes');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
    await assertStatusBannerContains(page, 'portaria', /clara nunes/i);

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expect(page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT)).toHaveValue(
      '2026-11-17',
    );
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);

    const { attendances } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(attendances[0]!.date).toBe('2026-11-17');
  });

  test('[F-14][Tier 1] aligns Portaria, Cozinha, and Refeitorio on local date at 23:30 BRT', async ({
    page,
  }) => {
    await page.clock.setFixedTime('2026-11-18T02:30:00.000Z');
    const student = makeSyntheticStudent({
      id: 'stu-brt-2330',
      name: 'Diego Santana',
      enrollment: '2026-BRT-2',
      shift: 'tarde',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [student] } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-BRT-2', 'Diego Santana');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expect(page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT)).toHaveValue(
      '2026-11-17',
    );
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
    await expectKpi(page, TEST_IDS.KPI_SOLICITADOS, 1);
    await expectKpi(page, TEST_IDS.KPI_PENDENTES, 1);

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await searchAndSelectStudent(page, 'refeitorio', '2026-BRT-2', 'Diego Santana');
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
    await assertStatusBannerContains(page, 'refeitorio', /entregue|confirmad/i);

    const { snacks } = await readIdbStores(page);
    expect(snacks).toHaveLength(1);
    expect(snacks[0]!.status).toBe('delivered');
    expect(snacks[0]!.date).toBe('2026-11-17');
  });

  test('[F-14][Tier 1] zero-pads single-digit month and day in YYYY-MM-DD', async ({
    page,
  }) => {
    await page.clock.setFixedTime('2026-03-04T15:00:00.000Z');
    const student = makeSyntheticStudent({
      id: 'stu-pad-1',
      name: 'Eduardo Braga',
      enrollment: '2026-PAD-1',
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
      '2026-03-04',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-PAD-1', 'Eduardo Braga');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_NO).click();

    const { attendances } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(attendances[0]!.date).toBe('2026-03-04');
  });

  test('[F-14][Tier 1] persists local date records across reload and filters by date', async ({
    page,
  }) => {
    await page.clock.setFixedTime('2026-11-17T17:00:00.000Z');
    const student = makeSyntheticStudent({
      id: 'stu-date-filter',
      name: 'Vitoria Araujo',
      enrollment: '2026-DATE-1',
      shift: 'manha',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [student] } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await searchAndSelectStudent(page, 'portaria', '2026-DATE-1', 'Vitoria Araujo');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    await navigateOpenRoute(page, ROUTES.cozinha);
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);

    await page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT).fill('2026-11-18');
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 0);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByTestId(TEST_IDS.COZINHA_DATE_INPUT).fill('2026-11-17');
    await expectKpi(page, TEST_IDS.KPI_PRESENTES, 1);
  });

  test('[F-15][Tier 1] resolves auto mode to each student shift without cross-shift warning', async ({
    page,
  }) => {
    const studentsSeed = [
      makeSyntheticStudent({
        id: 'stu-auto-m',
        name: 'Aluno Auto Manha',
        enrollment: '2026-AM-1',
        shift: 'manha',
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-auto-t',
        name: 'Aluno Auto Tarde',
        enrollment: '2026-AT-1',
        shift: 'tarde',
        descriptors: [],
      }),
      makeSyntheticStudent({
        id: 'stu-auto-i',
        name: 'Aluno Auto Integral',
        enrollment: '2026-AI-1',
        shift: 'integral',
        descriptors: [],
      }),
    ];
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: studentsSeed } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('auto');

    for (const st of studentsSeed) {
      await searchAndSelectStudent(page, 'portaria', st.enrollment, st.name);
      await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
      const banner = page.getByTestId(TEST_IDS.PORTARIA_STATUS_BANNER);
      await expect(banner).toBeVisible();
      await expect(banner).not.toContainText(/mas a operação está no turno/i);
    }

    const { attendances } = await readIdbStores(page);
    expect(attendances).toHaveLength(3);
    expect(attendances.map((a) => a.shift).sort()).toEqual([
      'integral',
      'manha',
      'tarde',
    ]);
  });

  test('[F-15][Tier 1] resolves matching explicit shift mode cleanly without warning', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-exp-t',
      name: 'Joana Tarde',
      enrollment: '2026-EXP-T',
      shift: 'tarde',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [student] } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('tarde');
    await searchAndSelectStudent(page, 'portaria', '2026-EXP-T', 'Joana Tarde');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    const banner = page.getByTestId(TEST_IDS.PORTARIA_STATUS_BANNER);
    await expect(banner).toBeVisible();
    await expect(banner).not.toContainText(/mas a operação está no turno/i);

    const { attendances } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(attendances[0]!.shift).toBe('tarde');
  });

  test('[F-15][Tier 1] allows integral student in explicit manha and tarde without warning', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-int-both',
      name: 'Thiago Integral',
      enrollment: '2026-INT-1',
      shift: 'integral',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [student] } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('manha');
    await searchAndSelectStudent(page, 'portaria', '2026-INT-1', 'Thiago Integral');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
    await expect(page.getByTestId(TEST_IDS.PORTARIA_STATUS_BANNER)).not.toContainText(
      /mas a operação está no turno/i,
    );

    await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('tarde');
    await searchAndSelectStudent(page, 'portaria', '2026-INT-1', 'Thiago Integral');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_NO).click();
    await expect(page.getByTestId(TEST_IDS.PORTARIA_STATUS_BANNER)).not.toContainText(
      /mas a operação está no turno/i,
    );

    const { attendances } = await readIdbStores(page);
    expect(attendances).toHaveLength(2);
    expect(attendances.map((a) => a.shift).sort()).toEqual(['manha', 'tarde']);
  });

  test('[F-15][Tier 1] shows cross-shift warning when manha student checks in during tarde', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-cross-mt',
      name: 'Renata Manha',
      enrollment: '2026-CROSS-1',
      shift: 'manha',
      descriptors: [],
    });
    await importBackupViaUi(
      page,
      makeBackupPayloadV1({ data: { students: [student] } }),
      'replace',
    );

    await navigateOpenRoute(page, ROUTES.portaria);
    await page.getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT).selectOption('tarde');
    await searchAndSelectStudent(page, 'portaria', '2026-CROSS-1', 'Renata Manha');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    const banner = page.getByTestId(TEST_IDS.PORTARIA_STATUS_BANNER);
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(/Manhã/i);
    await expect(banner).toContainText(/Tarde/i);

    const { attendances } = await readIdbStores(page);
    expect(attendances).toHaveLength(1);
    expect(attendances[0]!.shift).toBe('tarde');
    expect(attendances[0]!.studentShiftSnapshot).toBe('manha');
  });

  test('[F-15][Tier 1] resolves integral snack in Refeitorio under explicit manha after auto Portaria', async ({
    page,
  }) => {
    const student = makeSyntheticStudent({
      id: 'stu-int-fallback',
      name: 'Paulo Integral',
      enrollment: '2026-INT-FB',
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
    await searchAndSelectStudent(page, 'portaria', '2026-INT-FB', 'Paulo Integral');
    await page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();

    const beforePickup = await readIdbStores(page);
    expect(beforePickup.snacks).toHaveLength(1);
    expect(beforePickup.snacks[0]!.shift).toBe('integral');
    expect(beforePickup.snacks[0]!.date).toBe(localDateString());

    await navigateOpenRoute(page, ROUTES.refeitorio);
    await page.getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT).selectOption('manha');
    await searchAndSelectStudent(page, 'refeitorio', '2026-INT-FB', 'Paulo Integral');
    await page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
    await assertStatusBannerContains(page, 'refeitorio', /entregue|confirmad/i);

    const afterPickup = await readIdbStores(page);
    expect(afterPickup.snacks).toHaveLength(1);
    expect(afterPickup.snacks[0]!.status).toBe('delivered');
  });
});
