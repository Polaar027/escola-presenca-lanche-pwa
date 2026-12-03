import { expect, type Page } from '@playwright/test';
import type { Shift } from '../fixtures/backup-fixtures';

export const ROUTES = {
  home: '/',
  portaria: '/portaria',
  refeitorio: '/refeitorio',
  cozinha: '/cozinha',
  alunos: '/alunos',
  dados: '/dados',
} as const;

export type AppRoute = (typeof ROUTES)[keyof typeof ROUTES];

export const TEST_IDS = {
  // Navigation
  NAV_PORTARIA: 'nav-portaria',
  NAV_REFEITORIO: 'nav-refeitorio',
  NAV_COZINHA: 'nav-cozinha',
  NAV_ALUNOS: 'nav-alunos',
  NAV_DADOS: 'nav-dados',
  OFFLINE_INDICATOR: 'offline-indicator',
  // Portaria
  PORTARIA_SHIFT_SELECT: 'portaria-shift-select',
  PORTARIA_SEARCH_INPUT: 'portaria-search-input',
  PORTARIA_SEARCH_RESULTS: 'portaria-search-results',
  PORTARIA_SNACK_YES: 'portaria-snack-yes',
  PORTARIA_SNACK_NO: 'portaria-snack-no',
  PORTARIA_STATUS_BANNER: 'portaria-status-banner',
  // Refeitório
  REFEITORIO_SHIFT_SELECT: 'refeitorio-shift-select',
  REFEITORIO_SEARCH_INPUT: 'refeitorio-search-input',
  REFEITORIO_SEARCH_RESULTS: 'refeitorio-search-results',
  REFEITORIO_CONFIRM_PICKUP: 'refeitorio-confirm-pickup',
  REFEITORIO_EXCEPTIONAL_RELEASE: 'refeitorio-exceptional-release',
  REFEITORIO_STATUS_BANNER: 'refeitorio-status-banner',
  // Cozinha
  COZINHA_DATE_INPUT: 'cozinha-date-input',
  COZINHA_SHIFT_FILTER: 'cozinha-shift-filter',
  KPI_PRESENTES: 'kpi-presentes',
  KPI_SOLICITADOS: 'kpi-solicitados',
  KPI_ENTREGUES: 'kpi-entregues',
  KPI_PENDENTES: 'kpi-pendentes',
  COZINHA_ROSTER_LIST: 'cozinha-roster-list',
  // Alunos
  ALUNO_FORM_NAME: 'aluno-form-name',
  ALUNO_FORM_ENROLLMENT: 'aluno-form-enrollment',
  ALUNO_FORM_CLASS: 'aluno-form-class',
  ALUNO_FORM_SHIFT: 'aluno-form-shift',
  ALUNO_CAPTURE_FACE: 'aluno-capture-face',
  ALUNO_UPLOAD_PHOTO: 'aluno-upload-photo',
  ALUNO_SAVE_BTN: 'aluno-save-btn',
  ALUNOS_LIST: 'alunos-list',
  // Dados
  DADOS_EXPORT_BTN: 'dados-export-btn',
  DADOS_IMPORT_INPUT: 'dados-import-input',
  DADOS_IMPORT_MODE: 'dados-import-mode',
  DADOS_IMPORT_CONFIRM: 'dados-import-confirm',
  DADOS_THRESHOLD_INPUT: 'dados-threshold-input',
  DADOS_SAVE_SETTINGS: 'dados-save-settings',
} as const;

export interface CreateStudentUiInput {
  name: string;
  enrollment: string;
  className: string;
  shift: Shift;
  photoPath?: string;
  captureFaceCount?: number;
  expectSuccess?: boolean;
}

export async function assertNoAuthPrompt(page: Page): Promise<void> {
  const passwordInputs = await page.locator('input[type="password"]').count();
  expect(passwordInputs).toBe(0);

  const pathname = new URL(page.url()).pathname;
  expect(pathname).not.toMatch(/\/(login|auth|signin|pin|senha)\b/i);

  const bodyText = await page.locator('body').innerText();
  expect(bodyText).not.toMatch(
    /\b(faça login|digite (seu|o) pin|digite a senha|acesso restrito|login obrigatório|informe o pin)\b/i,
  );
}

export async function navigateOpenRoute(
  page: Page,
  route: AppRoute,
): Promise<void> {
  await page.goto(route, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId(TEST_IDS.NAV_PORTARIA)).toBeVisible();

  const pathname = new URL(page.url()).pathname;
  if (route === ROUTES.home) {
    expect([ROUTES.home, ROUTES.portaria]).toContain(pathname);
  } else {
    expect(pathname).toBe(route);
  }

  await assertNoAuthPrompt(page);
}

export async function createStudentViaUi(
  page: Page,
  studentInput: CreateStudentUiInput,
): Promise<void> {
  const currentPath = new URL(page.url()).pathname;
  if (currentPath !== ROUTES.alunos) {
    await navigateOpenRoute(page, ROUTES.alunos);
  }

  await page.getByTestId(TEST_IDS.ALUNO_FORM_NAME).fill(studentInput.name);
  await page
    .getByTestId(TEST_IDS.ALUNO_FORM_ENROLLMENT)
    .fill(studentInput.enrollment);
  await page.getByTestId(TEST_IDS.ALUNO_FORM_CLASS).fill(studentInput.className);
  await page
    .getByTestId(TEST_IDS.ALUNO_FORM_SHIFT)
    .selectOption(studentInput.shift);

  const saveBtn = page.getByTestId(TEST_IDS.ALUNO_SAVE_BTN);

  if (studentInput.photoPath) {
    const uploadContainer = page.getByTestId(TEST_IDS.ALUNO_UPLOAD_PHOTO);
    const tagName = await uploadContainer.evaluate((el) =>
      el.tagName.toLowerCase(),
    );
    const fileInput =
      tagName === 'input'
        ? uploadContainer
        : uploadContainer.locator('input[type="file"]').first();
    await fileInput.setInputFiles(studentInput.photoPath);
    await expect(saveBtn).toBeEnabled({ timeout: 20_000 });
  }

  const captureCount = studentInput.captureFaceCount ?? 0;
  if (captureCount > 0) {
    const captureBtn = page.getByTestId(TEST_IDS.ALUNO_CAPTURE_FACE);
    for (let i = 0; i < captureCount; i += 1) {
      await expect(captureBtn).toBeEnabled({ timeout: 20_000 });
      await captureBtn.click();
    }
    await expect(saveBtn).toBeEnabled({ timeout: 20_000 });
  }

  await saveBtn.click();

  if (studentInput.expectSuccess !== false) {
    const list = page.getByTestId(TEST_IDS.ALUNOS_LIST);
    await expect(list).toContainText(studentInput.enrollment);
  }
}

export async function searchAndSelectStudent(
  page: Page,
  area: 'portaria' | 'refeitorio',
  query: string,
  selectText?: string | RegExp,
): Promise<void> {
  const inputTestId =
    area === 'portaria'
      ? TEST_IDS.PORTARIA_SEARCH_INPUT
      : TEST_IDS.REFEITORIO_SEARCH_INPUT;
  const resultsTestId =
    area === 'portaria'
      ? TEST_IDS.PORTARIA_SEARCH_RESULTS
      : TEST_IDS.REFEITORIO_SEARCH_RESULTS;

  const searchInput = page.getByTestId(inputTestId);
  await searchInput.fill(query);

  const resultsContainer = page.getByTestId(resultsTestId);
  await expect(resultsContainer).toBeVisible();

  const interactiveItems = resultsContainer.locator(
    'button, [role="button"], [role="option"]',
  );
  const allItems = resultsContainer.locator(
    'button, [role="button"], [role="option"], li',
  );
  const listItems = resultsContainer.locator('li');

  if (selectText !== undefined) {
    await expect(allItems.filter({ hasText: selectText }).first()).toBeVisible();

    const matchedInteractive = interactiveItems
      .filter({ hasText: selectText })
      .first();
    if ((await matchedInteractive.count()) > 0) {
      await expect(matchedInteractive).toBeVisible();
      await matchedInteractive.click();
      return;
    }

    const matchedListItem = listItems.filter({ hasText: selectText }).first();
    await expect(matchedListItem).toBeVisible();
    const nestedAction = matchedListItem
      .locator('button, [role="button"]')
      .first();
    if ((await nestedAction.count()) > 0) {
      await expect(nestedAction).toBeVisible();
      await nestedAction.click();
    } else {
      await matchedListItem.click();
    }
    return;
  }

  await expect(allItems.first()).toBeVisible();
  if ((await interactiveItems.count()) > 0) {
    const firstInteractive = interactiveItems.first();
    await expect(firstInteractive).toBeVisible();
    await firstInteractive.click();
  } else {
    const firstListItem = listItems.first();
    await expect(firstListItem).toBeVisible();
    await firstListItem.click();
  }
}

export async function assertStatusBannerContains(
  page: Page,
  area: 'portaria' | 'refeitorio',
  expectedText: string | RegExp,
): Promise<void> {
  const bannerTestId =
    area === 'portaria'
      ? TEST_IDS.PORTARIA_STATUS_BANNER
      : TEST_IDS.REFEITORIO_STATUS_BANNER;
  const banner = page.getByTestId(bannerTestId);
  await expect(banner).toBeVisible();
  await expect(banner).toContainText(expectedText);
}
