// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import claudeMdContent from '../../CLAUDE.md?raw';
import projectMapMdContent from '../../docs/PROJECT_MAP.md?raw';
import specMdContent from '../../docs/SPEC.md?raw';
import App from '../App';
import { TEST_IDS } from '../domain/contracts';
import { getLocalDateString } from '../domain/dateShift';
import { AlunosPage } from '../pages/AlunosPage';
import { CantinaPage } from '../pages/CantinaPage';
import { DadosPage } from '../pages/DadosPage';
import { PresencasDashboardPage } from '../pages/PresencasDashboardPage';
import { PortariaPage } from '../pages/PortariaPage';
import { RefeitorioPage } from '../pages/RefeitorioPage';
import { schoolService } from '../services/schoolService';
import { resetDbForTests } from '../storage/db';

function make128Descriptor(seed = 0.25): number[] {
  return Array.from({ length: 128 }, (_, i) =>
    Number((seed + i * 0.001).toFixed(5)),
  );
}

describe('M4 & M5 End-to-End UI Workflows & Context Engineering Docs', () => {
  beforeEach(async () => {
    await resetDbForTests();
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value: true,
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi
          .fn()
          .mockRejectedValue(
            new DOMException('No camera in jsdom', 'NotFoundError'),
          ),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
  });

  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    await resetDbForTests();
  });

  it('renders 3 completely isolated portals: Operational App (/portaria, /refeitorio, /configuracoes), Cantina (/cantina with only snack numbers & snack students), and Coordenação (/dashboard with Alunos & Dados)', async () => {
    window.history.pushState({}, '', '/');
    const { unmount } = render(<App />);

    // 1. Operational AppShell redirects / -> /portaria with ONLY 3 tabs
    await waitFor(() => {
      expect(screen.getByTestId(TEST_IDS.nav.portaria)).toBeTruthy();
      expect(screen.getByTestId(TEST_IDS.nav.refeitorio)).toBeTruthy();
      expect(screen.getByTestId(TEST_IDS.nav.configuracoes)).toBeTruthy();
      expect(screen.getByTestId(TEST_IDS.portaria.shiftSelect)).toBeTruthy();
    });

    // Cozinha, Alunos and Dados MUST NOT appear in the operational mobile navbar
    expect(screen.queryByTestId(TEST_IDS.nav.cozinha)).toBeNull();
    expect(screen.queryByTestId(TEST_IDS.nav.alunos)).toBeNull();
    expect(screen.queryByTestId(TEST_IDS.nav.dados)).toBeNull();

    expect(document.querySelectorAll('input[type="password"]').length).toBe(0);

    const indicator = screen.getByTestId(TEST_IDS.nav.offlineIndicator);
    expect(indicator.textContent).toMatch(/Online|Modo Offline/i);

    fireEvent(window, new Event('offline'));
    await waitFor(() => {
      expect(indicator.textContent).toContain('Modo Offline');
    });

    fireEvent(window, new Event('online'));
    await waitFor(() => {
      expect(indicator.textContent).toContain('Online');
    });

    // Navigate to Refeitório inside AppShell
    fireEvent.click(screen.getByTestId(TEST_IDS.nav.refeitorio));
    await waitFor(() => {
      expect(screen.getByTestId(TEST_IDS.refeitorio.shiftSelect)).toBeTruthy();
    });

    // Navigate to Configurações inside AppShell (Backup/Transfer & P2P only)
    fireEvent.click(screen.getByTestId(TEST_IDS.nav.configuracoes));
    await waitFor(() => {
      expect(screen.getByTestId(TEST_IDS.configuracoes.exportBtn)).toBeTruthy();
      expect(screen.getByTestId(TEST_IDS.configuracoes.p2pStatus)).toBeTruthy();
    });
    expect(document.querySelectorAll('input[type="password"]').length).toBe(0);
    unmount();

    // 2. Cantina Portal (/cantina) renders CantinaShell with NO Coordenação or Operational nav tabs
    window.history.pushState({}, '', '/cantina');
    const { unmount: unmountCantina } = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId(TEST_IDS.cantina.shell)).toBeTruthy();
      expect(screen.getByTestId(TEST_IDS.cozinha.kpiSolicitados)).toBeTruthy();
      expect(screen.getByTestId(TEST_IDS.cozinha.kpiPendentes)).toBeTruthy();
      expect(screen.getByTestId(TEST_IDS.cozinha.kpiEntregues)).toBeTruthy();
    });
    expect(screen.queryByTestId(TEST_IDS.nav.alunos)).toBeNull();
    expect(screen.queryByTestId(TEST_IDS.nav.dados)).toBeNull();
    expect(screen.queryByTestId(TEST_IDS.nav.portaria)).toBeNull();
    expect(screen.queryByTestId(TEST_IDS.nav.refeitorio)).toBeNull();
    unmountCantina();

    // 3. Coordenação Dashboard (/dashboard -> /dashboard/presencas) renders DashboardShell with Presenças por Turma, Alunos and Dados
    window.history.pushState({}, '', '/dashboard');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId(TEST_IDS.dashboard.shell)).toBeTruthy();
      expect(screen.getByTestId(TEST_IDS.nav.presencas)).toBeTruthy();
      expect(screen.getByTestId(TEST_IDS.nav.alunos)).toBeTruthy();
      expect(screen.getByTestId(TEST_IDS.nav.dados)).toBeTruthy();
      expect(screen.getByTestId(TEST_IDS.presencas.kpiTotal)).toBeTruthy();
    });
    expect(screen.queryByTestId(TEST_IDS.nav.cozinha)).toBeNull();

    // Navigate to Alunos inside DashboardShell
    fireEvent.click(screen.getByTestId(TEST_IDS.nav.alunos));
    await waitFor(() => {
      expect(screen.getByTestId(TEST_IDS.alunos.formName)).toBeTruthy();
    });

    // Navigate to Dados & Sync inside DashboardShell
    fireEvent.click(screen.getByTestId(TEST_IDS.nav.dados));
    await waitFor(() => {
      expect(screen.getByTestId(TEST_IDS.dados.exportBtn)).toBeTruthy();
      expect(screen.getByTestId(TEST_IDS.dashboard.p2pHostBtn)).toBeTruthy();
      expect(
        screen.getByTestId(TEST_IDS.dashboard.attendanceExportCsvBtn),
      ).toBeTruthy();
    });
    expect(document.querySelectorAll('input[type="password"]').length).toBe(0);
  });

  it('completes full school day cycle: Alunos registration -> Portaria check-in & snack intent -> Cozinha KPIs -> Refeitório normal pickup, duplicate block & exceptional release', async () => {
    // 1. Register two students via AlunosPage UI
    const { unmount: unmountAlunos } = render(
      <MemoryRouter initialEntries={['/alunos']}>
        <AlunosPage />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByTestId(TEST_IDS.alunos.formName), {
      target: { value: 'Ana Clara Souza' },
    });
    fireEvent.change(screen.getByTestId(TEST_IDS.alunos.formEnrollment), {
      target: { value: 'MAT-2026-001' },
    });
    fireEvent.change(screen.getByTestId(TEST_IDS.alunos.formClass), {
      target: { value: '5º Ano A' },
    });
    fireEvent.change(screen.getByTestId(TEST_IDS.alunos.formShift), {
      target: { value: 'manha' },
    });
    fireEvent.click(screen.getByTestId(TEST_IDS.alunos.saveBtn));

    await waitFor(() => {
      expect(
        screen.getByTestId(TEST_IDS.alunos.list).textContent,
      ).toContain('MAT-2026-001');
    });

    fireEvent.change(screen.getByTestId(TEST_IDS.alunos.formName), {
      target: { value: 'Bruno Henrique Lima' },
    });
    fireEvent.change(screen.getByTestId(TEST_IDS.alunos.formEnrollment), {
      target: { value: 'MAT-2026-002' },
    });
    fireEvent.change(screen.getByTestId(TEST_IDS.alunos.formClass), {
      target: { value: '5º Ano B' },
    });
    fireEvent.change(screen.getByTestId(TEST_IDS.alunos.formShift), {
      target: { value: 'manha' },
    });
    fireEvent.click(screen.getByTestId(TEST_IDS.alunos.saveBtn));

    await waitFor(() => {
      expect(
        screen.getByTestId(TEST_IDS.alunos.list).textContent,
      ).toContain('MAT-2026-002');
    });
    unmountAlunos();

    // 2. Portaria: check in Ana Clara with snack = YES, and Bruno with snack = NO
    const { unmount: unmountPortaria } = render(
      <MemoryRouter initialEntries={['/portaria']}>
        <PortariaPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId(TEST_IDS.portaria.shiftSelect)).toBeTruthy();
    });
    fireEvent.change(screen.getByTestId(TEST_IDS.portaria.shiftSelect), {
      target: { value: 'manha' },
    });

    fireEvent.change(screen.getByTestId(TEST_IDS.portaria.searchInput), {
      target: { value: 'ana clara' },
    });
    const portariaResults = screen.getByTestId(TEST_IDS.portaria.searchResults);
    await waitFor(() => {
      expect(portariaResults.textContent).toContain('Ana Clara Souza');
    });
    const anaOption = within(portariaResults)
      .getAllByRole('option')
      .find((btn) => btn.textContent?.includes('Ana Clara Souza'));
    expect(anaOption).toBeTruthy();
    fireEvent.click(anaOption!);

    await waitFor(() => {
      expect(screen.getByTestId(TEST_IDS.portaria.snackYes)).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId(TEST_IDS.portaria.snackYes));

    await waitFor(() => {
      expect(
        screen.getByTestId(TEST_IDS.portaria.statusBanner).textContent,
      ).toMatch(/Presença registrada|Ana Clara Souza/i);
    });

    // Search Bruno by matrícula and select snack = NO
    fireEvent.change(screen.getByTestId(TEST_IDS.portaria.searchInput), {
      target: { value: 'MAT-2026-002' },
    });
    await waitFor(() => {
      expect(portariaResults.textContent).toContain('Bruno Henrique Lima');
    });
    const brunoOption = within(portariaResults)
      .getAllByRole('option')
      .find((btn) => btn.textContent?.includes('Bruno Henrique Lima'));
    fireEvent.click(brunoOption!);

    await waitFor(() => {
      expect(screen.getByTestId(TEST_IDS.portaria.snackNo)).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId(TEST_IDS.portaria.snackNo));

    await waitFor(() => {
      expect(
        screen.getByTestId(TEST_IDS.portaria.statusBanner).textContent,
      ).toContain('Bruno Henrique Lima');
    });
    unmountPortaria();

    // 3. Cantina: verify snack KPIs (Solicitados = 1, Entregues = 0, Pendentes = 1) and that ONLY Ana Clara (who wants snack) appears while Bruno (snack = NO) is hidden
    const { unmount: unmountCantina } = render(
      <MemoryRouter initialEntries={['/cantina']}>
        <CantinaPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId(TEST_IDS.cozinha.kpiSolicitados).textContent?.match(/\d+/)?.[0],
      ).toBe('1');
      expect(
        screen.getByTestId(TEST_IDS.cozinha.kpiEntregues).textContent?.match(/\d+/)?.[0],
      ).toBe('0');
      expect(
        screen.getByTestId(TEST_IDS.cozinha.kpiPendentes).textContent?.match(/\d+/)?.[0],
      ).toBe('1');
    });
    const cantinaRosterText =
      screen.getByTestId(TEST_IDS.cozinha.rosterList).textContent ?? '';
    expect(cantinaRosterText).toContain('Ana Clara Souza');
    expect(cantinaRosterText).not.toContain('Bruno Henrique Lima');
    unmountCantina();

    // 3b. Coordenação Presenças por Turma (/dashboard/presencas): verify both present students appear separated into their 2 classes ('5º Ano A' and '5º Ano B')
    const { unmount: unmountPresencas } = render(
      <MemoryRouter initialEntries={['/dashboard/presencas']}>
        <PresencasDashboardPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId(TEST_IDS.presencas.kpiTotal).textContent?.match(/\d+/)?.[0],
      ).toBe('2');
      expect(
        screen.getByTestId(TEST_IDS.presencas.kpiTurmas).textContent?.match(/\d+/)?.[0],
      ).toBe('2');
    });
    const byClassText =
      screen.getByTestId(TEST_IDS.presencas.byClassList).textContent ?? '';
    expect(byClassText).toContain('Turma: 5º Ano A');
    expect(byClassText).toContain('Ana Clara Souza');
    expect(byClassText).toContain('Turma: 5º Ano B');
    expect(byClassText).toContain('Bruno Henrique Lima');
    unmountPresencas();

    // 4. Refeitório: deliver Ana's snack, verify duplicate pickup block, and release Bruno's snack exceptionally
    const { unmount: unmountRefeitorio } = render(
      <MemoryRouter initialEntries={['/refeitorio']}>
        <RefeitorioPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId(TEST_IDS.refeitorio.shiftSelect)).toBeTruthy();
    });
    fireEvent.change(screen.getByTestId(TEST_IDS.refeitorio.shiftSelect), {
      target: { value: 'manha' },
    });

    fireEvent.change(screen.getByTestId(TEST_IDS.refeitorio.searchInput), {
      target: { value: 'MAT-2026-001' },
    });
    const refResults = screen.getByTestId(TEST_IDS.refeitorio.searchResults);
    await waitFor(() => {
      expect(refResults.textContent).toContain('Ana Clara Souza');
    });
    fireEvent.click(
      within(refResults)
        .getAllByRole('option')
        .find((b) => b.textContent?.includes('Ana Clara Souza'))!,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId(TEST_IDS.refeitorio.confirmPickup),
      ).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId(TEST_IDS.refeitorio.confirmPickup));

    await waitFor(() => {
      expect(
        screen.getByTestId(TEST_IDS.refeitorio.statusBanner).textContent,
      ).toMatch(/entregue|liberado|confirmada/i);
    });

    // Re-select Ana Clara -> must block duplicate pickup in the same shift
    fireEvent.change(screen.getByTestId(TEST_IDS.refeitorio.searchInput), {
      target: { value: 'MAT-2026-001' },
    });
    await waitFor(() => {
      expect(refResults.textContent).toContain('Ana Clara Souza');
    });
    fireEvent.click(
      within(refResults)
        .getAllByRole('option')
        .find((b) => b.textContent?.includes('Ana Clara Souza'))!,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId(TEST_IDS.refeitorio.statusBanner).textContent,
      ).toMatch(/bloquead|já retir|entregue/i);
    });

    // Select Bruno (who marked snack = NO at Portaria) -> exceptional release
    fireEvent.change(screen.getByTestId(TEST_IDS.refeitorio.searchInput), {
      target: { value: 'MAT-2026-002' },
    });
    await waitFor(() => {
      expect(refResults.textContent).toContain('Bruno Henrique Lima');
    });
    fireEvent.click(
      within(refResults)
        .getAllByRole('option')
        .find((b) => b.textContent?.includes('Bruno Henrique Lima'))!,
    );

    await waitFor(() => {
      const btn = screen.getByTestId(
        TEST_IDS.refeitorio.exceptionalRelease,
      ) as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
    });
    fireEvent.click(screen.getByTestId(TEST_IDS.refeitorio.exceptionalRelease));

    // 5. Verify final Kitchen Dashboard math invariants (Presentes = 2, Solicitados = 1, Entregues = 2 [1 normal + 1 excepcional], Pendentes = 0)
    await waitFor(async () => {
      const dashboard = await schoolService.getKitchenDashboard(
        getLocalDateString(),
        'manha',
      );
      expect(dashboard.counts.presentCount).toBe(2);
      expect(dashboard.counts.requestedForecastCount).toBe(1);
      expect(dashboard.counts.deliveredNormalCount).toBe(1);
      expect(dashboard.counts.deliveredExceptionalCount).toBe(1);
      expect(dashboard.counts.deliveredTotalCount).toBe(2);
      expect(dashboard.counts.pendingCount).toBe(0);
    });
    unmountRefeitorio();
  });

  it('supports DadosPage settings update and JSON backup export/import cycle', async () => {
    await schoolService.createStudent({
      name: 'Carlos Eduardo',
      enrollment: 'MAT-900',
      className: '6º Ano A',
      shift: 'tarde',
      descriptors: [make128Descriptor(0.4)],
    });

    const exportedJson = await schoolService.exportBackupJson();
    await resetDbForTests();

    render(
      <MemoryRouter initialEntries={['/dados']}>
        <DadosPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId(TEST_IDS.dados.thresholdInput)).toBeTruthy();
    });

    const thresholdInput = screen.getByTestId(TEST_IDS.dados.thresholdInput);
    fireEvent.change(thresholdInput, { target: { value: '0.48' } });
    fireEvent.click(screen.getByTestId(TEST_IDS.dados.saveSettings));

    await waitFor(async () => {
      const settings = await schoolService.getSettings();
      expect(settings.matchThreshold).toBeCloseTo(0.48, 2);
    });

    const importInput = screen.getByTestId(
      TEST_IDS.dados.importInput,
    ) as HTMLInputElement;
    const file = new File([exportedJson], 'backup.json', {
      type: 'application/json',
    });
    fireEvent.change(importInput, { target: { files: [file] } });
    fireEvent.change(screen.getByTestId(TEST_IDS.dados.importMode), {
      target: { value: 'replace' },
    });
    fireEvent.click(screen.getByTestId(TEST_IDS.dados.importConfirm));

    await waitFor(async () => {
      const students = await schoolService.listStudents();
      expect(students).toHaveLength(1);
      expect(students[0].name).toBe('Carlos Eduardo');
      expect(students[0].descriptors[0]).toHaveLength(128);
    });
  });

  it('verifies Context Engineering documentation files (CLAUDE.md, docs/SPEC.md, docs/PROJECT_MAP.md)', () => {
    expect(claudeMdContent.length).toBeGreaterThan(200);
    expect(specMdContent.length).toBeGreaterThan(200);
    expect(projectMapMdContent.length).toBeGreaterThan(200);

    expect(claudeMdContent).toContain('npm.cmd run build');
    expect(claudeMdContent).toContain('npm.cmd test');
    expect(claudeMdContent).toContain('docs/SPEC.md');
    expect(claudeMdContent).toContain('docs/PROJECT_MAP.md');

    expect(specMdContent).toContain('/portaria');
    expect(specMdContent).toContain('/refeitorio');
    expect(specMdContent).toContain('/cozinha');
    expect(specMdContent).toContain('/alunos');
    expect(specMdContent).toContain('/dados');
    expect(specMdContent).toContain('Liberar Excepcionalmente');
    expect(specMdContent).toContain('BackupPayloadV1');

    expect(projectMapMdContent).toContain('PortariaPage.tsx');
    expect(projectMapMdContent).toContain('RefeitorioPage.tsx');
    expect(projectMapMdContent).toContain('CozinhaPage.tsx');
    expect(projectMapMdContent).toContain('AlunosPage.tsx');
    expect(projectMapMdContent).toContain('DadosPage.tsx');
    expect(projectMapMdContent).toContain('ManualSearchPanel.tsx');
    expect(projectMapMdContent).toContain('StatusBanner.tsx');
  });
});
