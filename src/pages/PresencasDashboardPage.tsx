import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  Clock,
  Filter,
  GraduationCap,
  Radio,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCheck,
  Users,
} from 'lucide-react';
import {
  TEST_IDS,
  type KitchenDashboardCounts,
  type KitchenDashboardData,
  type KitchenRosterRow,
} from '../domain/contracts';
import { getLocalDateString, normalizeText } from '../domain/dateShift';
import {
  SHIFT_FILTER_LABELS,
  SHIFT_LABELS,
  type ShiftFilter,
} from '../domain/types';
import { schoolService } from '../services/schoolService';
import { useE2EESync } from '../services/sync/e2eeSyncClient';

const EMPTY_COUNTS: KitchenDashboardCounts = {
  presentCount: 0,
  requestedForecastCount: 0,
  deliveredNormalCount: 0,
  deliveredExceptionalCount: 0,
  deliveredTotalCount: 0,
  pendingCount: 0,
};

export interface ClassAttendanceGroup {
  className: string;
  students: KitchenRosterRow[];
}

function formatTimePtBr(iso?: string): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  const hours = String(parsed.getHours()).padStart(2, '0');
  const minutes = String(parsed.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

export function PresencasDashboardPage() {
  const classFilterId = useId();
  const searchInputId = useId();

  const [selectedDate, setSelectedDate] = useState<string>(() =>
    getLocalDateString(),
  );
  const [shiftFilter, setShiftFilter] = useState<ShiftFilter>('todos');
  const [selectedClass, setSelectedClass] = useState<string>('todas');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [dashboard, setDashboard] = useState<KitchenDashboardData>(() => ({
    date: getLocalDateString(),
    shiftFilter: 'todos',
    counts: EMPTY_COUNTS,
    rows: [],
  }));
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [dateWarning, setDateWarning] = useState<string | null>(null);
  const [isRefreshingCloud, setIsRefreshingCloud] = useState<boolean>(false);

  const loadDashboard = useCallback(async () => {
    const trimmedDate = selectedDate.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmedDate)) {
      setDashboard({
        date: trimmedDate || getLocalDateString(),
        shiftFilter,
        counts: EMPTY_COUNTS,
        rows: [],
      });
      setDateWarning(
        trimmedDate === ''
          ? 'Selecione uma data válida para visualizar as presenças por turma.'
          : 'Data informada inválida.',
      );
      setIsLoading(false);
      return;
    }

    try {
      const data = await schoolService.getKitchenDashboard(
        trimmedDate,
        shiftFilter,
      );
      setDashboard(data);
      setDateWarning(null);
    } catch {
      setDashboard({
        date: trimmedDate,
        shiftFilter,
        counts: EMPTY_COUNTS,
        rows: [],
      });
    } finally {
      setIsLoading(false);
    }
  }, [selectedDate, shiftFilter]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    const unsubscribe = schoolService.subscribe?.(() => {
      void loadDashboard();
    });
    return () => {
      unsubscribe?.();
    };
  }, [loadDashboard]);

  // Live Zero-Knowledge E2EE Sync every 3.5 seconds
  const { lastSyncedAt, syncStatus, syncNow } = useE2EESync({
    enabled: true,
    intervalMs: 3500,
    onMerged: () => {
      void loadDashboard();
    },
  });

  const handleManualCloudRefresh = async () => {
    setIsRefreshingCloud(true);
    try {
      await syncNow();
      await loadDashboard();
    } finally {
      setIsRefreshingCloud(false);
    }
  };

  // Only students who passed through Portaria (present === true)
  const presentRows = useMemo<KitchenRosterRow[]>(() => {
    return dashboard.rows.filter((row) => row.present);
  }, [dashboard.rows]);

  // Available classes among present students
  const availableClasses = useMemo<string[]>(() => {
    const set = new Set<string>();
    for (const row of presentRows) {
      const clean = row.className.trim() || 'Sem Turma';
      set.add(clean);
    }
    return Array.from(set).sort((a, b) =>
      a.localeCompare(b, 'pt-BR', { numeric: true, sensitivity: 'base' }),
    );
  }, [presentRows]);

  useEffect(() => {
    if (
      selectedClass !== 'todas' &&
      !availableClasses.includes(selectedClass)
    ) {
      setSelectedClass('todas');
    }
  }, [availableClasses, selectedClass]);

  // Filtered present students
  const filteredPresentRows = useMemo<KitchenRosterRow[]>(() => {
    const normQuery = normalizeText(searchQuery);
    return presentRows.filter((row) => {
      const rowClass = row.className.trim() || 'Sem Turma';
      if (selectedClass !== 'todas' && rowClass !== selectedClass) {
        return false;
      }
      if (!normQuery) {
        return true;
      }
      return (
        normalizeText(row.studentName).includes(normQuery) ||
        normalizeText(row.enrollment).includes(normQuery) ||
        normalizeText(rowClass).includes(normQuery)
      );
    });
  }, [presentRows, selectedClass, searchQuery]);

  // Grouped by Class (Turma)
  const classGroups = useMemo<ClassAttendanceGroup[]>(() => {
    const map = new Map<string, KitchenRosterRow[]>();
    for (const row of filteredPresentRows) {
      const className = row.className.trim() || 'Sem Turma';
      const list = map.get(className) ?? [];
      list.push(row);
      map.set(className, list);
    }

    const groups: ClassAttendanceGroup[] = [];
    for (const [className, students] of map.entries()) {
      students.sort((a, b) =>
        a.studentName.localeCompare(b.studentName, 'pt-BR', {
          sensitivity: 'base',
        }),
      );
      groups.push({ className, students });
    }

    groups.sort((a, b) =>
      a.className.localeCompare(b.className, 'pt-BR', {
        numeric: true,
        sensitivity: 'base',
      }),
    );
    return groups;
  }, [filteredPresentRows]);

  const facialCount = useMemo(
    () =>
      presentRows.filter((r) => r.attendanceMethod === 'face').length,
    [presentRows],
  );
  const manualCount = useMemo(
    () =>
      presentRows.filter((r) => r.attendanceMethod !== 'face').length,
    [presentRows],
  );

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Header & Filters */}
      <section className="rounded-xl border-[1.5px] border-[#1C211A] bg-white p-4 shadow-[0_2px_0_rgba(20,24,18,0.08)] sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#D2DBD0] pb-2.5">
          <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
            COORDENAÇÃO · PRESENÇAS NA PORTARIA SEPARADAS POR TURMA
          </span>

          <div className="flex flex-wrap items-center gap-2">
            <span className="nb-mono inline-flex items-center gap-1.5 rounded-full border border-[#141812] bg-[#EFF7D4] px-2.5 py-0.5 text-[10px] font-extrabold text-[#141812]">
              <Radio className="h-3 w-3 text-[#141812]" aria-hidden="true" />
              <span>
                {syncStatus === 'synced' && lastSyncedAt
                  ? `TEMPO REAL ATIVO (${formatTimePtBr(lastSyncedAt)})`
                  : 'TEMPO REAL · AUTO-SYNC 4S'}
              </span>
            </span>

            <button
              type="button"
              onClick={() => {
                void handleManualCloudRefresh();
              }}
              disabled={isRefreshingCloud}
              className="nb-mono inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-[#1C211A] bg-[#F3F6EF] px-2.5 py-0.5 text-[10px] font-bold text-[#141812] hover:bg-[#BCE34A]"
            >
              <RefreshCw
                className={`h-3 w-3 ${isRefreshingCloud ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Atualizar agora</span>
            </button>
          </div>
        </div>

        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <GraduationCap
                className="h-5 w-5 shrink-0 text-[#141812]"
                aria-hidden="true"
              />
              <h2 className="truncate text-lg font-extrabold tracking-tight text-[#141812] sm:text-xl">
                Alunos Presentes por Turma
              </h2>
            </div>
            <p className="mt-1 text-sm font-medium text-[#525B4E]">
              Relação em tempo real dos alunos que registraram entrada na Portaria, organizada por turma para acompanhamento pedagógico e repasse aos professores.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <label
                htmlFor={TEST_IDS.presencas.dateInput}
                className="nb-mono flex items-center gap-1.5 text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
              >
                <Calendar
                  className="h-3.5 w-3.5 text-[#141812]"
                  aria-hidden="true"
                />
                <span>DATA</span>
              </label>
              <input
                id={TEST_IDS.presencas.dateInput}
                data-testid={TEST_IDS.presencas.dateInput}
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="nb-mono min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-bold text-[#141812] focus:border-[#141812] focus:outline-2 focus:outline-[#BCE34A]"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor={TEST_IDS.presencas.shiftFilter}
                className="nb-mono flex items-center gap-1.5 text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
              >
                <Filter
                  className="h-3.5 w-3.5 text-[#141812]"
                  aria-hidden="true"
                />
                <span>TURNO</span>
              </label>
              <select
                id={TEST_IDS.presencas.shiftFilter}
                data-testid={TEST_IDS.presencas.shiftFilter}
                value={shiftFilter}
                onChange={(e) => setShiftFilter(e.target.value as ShiftFilter)}
                className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-bold text-[#141812] focus:border-[#141812] focus:outline-2 focus:outline-[#BCE34A]"
              >
                <option value="todos">{SHIFT_FILTER_LABELS.todos}</option>
                <option value="manha">{SHIFT_FILTER_LABELS.manha}</option>
                <option value="tarde">{SHIFT_FILTER_LABELS.tarde}</option>
                <option value="integral">{SHIFT_FILTER_LABELS.integral}</option>
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor={classFilterId}
                className="nb-mono flex items-center gap-1.5 text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
              >
                <Users
                  className="h-3.5 w-3.5 text-[#141812]"
                  aria-hidden="true"
                />
                <span>TURMA</span>
              </label>
              <select
                id={classFilterId}
                data-testid={TEST_IDS.presencas.classFilter}
                value={selectedClass}
                onChange={(e) => setSelectedClass(e.target.value)}
                className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-bold text-[#141812] focus:border-[#141812] focus:outline-2 focus:outline-[#BCE34A]"
              >
                <option value="todas">Todas as turmas ({availableClasses.length})</option>
                {availableClasses.map((cls) => (
                  <option key={cls} value={cls}>
                    {cls}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {dateWarning && (
          <div
            role="status"
            className="mt-3 flex items-center gap-2 rounded-lg border-[1.5px] border-[#92400E] bg-[#FEF3C7] px-3 py-2 text-xs font-bold text-[#78350F]"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{dateWarning}</span>
          </div>
        )}
      </section>

      {/* KPIs of Attendance */}
      <section
        aria-label="Indicadores de presença na portaria"
        className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4"
      >
        <div
          data-testid={TEST_IDS.presencas.kpiTotal}
          className="rounded-xl border-[1.5px] border-[#1C211A] bg-[#EFF7D4] p-4 shadow-[0_2px_0_rgba(20,24,18,0.08)]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#141812] uppercase">
              TOTAL DE PRESENTES
            </span>
            <span className="nb-mono inline-flex items-center gap-1 rounded-full border border-[#141812] bg-[#BCE34A] px-2 py-0.5 text-[10px] font-extrabold text-[#141812]">
              <UserCheck className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>PORTARIA</span>
            </span>
          </div>
          <p className="nb-mono mt-2 text-4xl font-black tracking-tight text-[#141812] tabular-nums">
            {presentRows.length}
          </p>
          <div className="mt-2 flex items-center justify-between gap-2 border-t border-[#141812]/20 pt-2">
            <p className="text-xs font-bold text-[#141812]">
              Alunos que passaram na portaria hoje
            </p>
            <span className="nb-mono rounded border border-[#141812] bg-white px-1.5 py-0.5 text-[10px] font-bold text-[#141812]">
              01
            </span>
          </div>
        </div>

        <div
          data-testid={TEST_IDS.presencas.kpiTurmas}
          className="rounded-xl border-[1.5px] border-[#1C211A] bg-white p-4 shadow-[0_2px_0_rgba(20,24,18,0.08)]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              TURMAS COM PRESENÇA
            </span>
            <span className="nb-mono inline-flex items-center gap-1 rounded-full border border-[#141812] bg-[#EFF7D4] px-2 py-0.5 text-[10px] font-extrabold text-[#141812]">
              <GraduationCap className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>TURMAS</span>
            </span>
          </div>
          <p className="nb-mono mt-2 text-4xl font-black tracking-tight text-[#141812] tabular-nums">
            {availableClasses.length}
          </p>
          <div className="mt-2 flex items-center justify-between gap-2 border-t border-[#D2DBD0] pt-2">
            <p className="text-xs font-medium text-[#525B4E]">
              Turmas ativas com alunos presentes
            </p>
            <span className="nb-mono rounded border border-[#C9D2C5] bg-[#F3F6EF] px-1.5 py-0.5 text-[10px] font-bold text-[#525B4E]">
              02
            </span>
          </div>
        </div>

        <div
          data-testid={TEST_IDS.presencas.kpiFacial}
          className="rounded-xl border-[1.5px] border-[#1C211A] bg-white p-4 shadow-[0_2px_0_rgba(20,24,18,0.08)]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              RECONHECIMENTO FACIAL
            </span>
            <span className="nb-mono inline-flex items-center gap-1 rounded-full border border-[#141812] bg-[#BCE34A] px-2 py-0.5 text-[10px] font-extrabold text-[#141812]">
              <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>128D</span>
            </span>
          </div>
          <p className="nb-mono mt-2 text-4xl font-black tracking-tight text-[#141812] tabular-nums">
            {facialCount}
          </p>
          <div className="mt-2 flex items-center justify-between gap-2 border-t border-[#D2DBD0] pt-2">
            <p className="nb-mono text-xs font-bold text-[#141812]">
              <span>Facial: {facialCount}</span>
              {' · '}
              <span>Manual: {manualCount}</span>
            </p>
            <span className="nb-mono rounded border border-[#C9D2C5] bg-[#F3F6EF] px-1.5 py-0.5 text-[10px] font-bold text-[#525B4E]">
              03
            </span>
          </div>
        </div>
      </section>

      {/* Search & Class-Separated Attendance Matrix */}
      <div className="rounded-xl border-2 border-[#BCE34A] bg-[#F5FAEC] p-1.5 shadow-[0_2px_0_rgba(20,24,18,0.08)]">
        <section className="rounded-lg border-[1.5px] border-[#1C211A] bg-white p-4 sm:p-5">
          <div className="flex flex-col gap-3 border-b border-[#D2DBD0] pb-4 md:flex-row md:items-center md:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="nb-mono rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-extrabold text-[#141812]">
                  MATRIZ POR TURMA
                </span>
                <h3 className="text-base font-extrabold tracking-tight text-[#141812]">
                  Lista de Presença Separada por Turmas
                </h3>
                <span className="nb-mono rounded-full border border-[#141812] bg-[#EFF7D4] px-2.5 py-0.5 text-xs font-extrabold text-[#141812]">
                  {filteredPresentRows.length} presente(s) em {classGroups.length} turma(s)
                </span>
              </div>
              <p className="nb-mono mt-1 text-xs font-medium text-[#525B4E]">
                Exibe todos os alunos que passaram pela Portaria na data {dashboard.date}
              </p>
            </div>

            <div className="relative w-full md:w-72">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#525B4E]"
                aria-hidden="true"
              />
              <input
                id={searchInputId}
                data-testid={TEST_IDS.presencas.searchInput}
                type="search"
                aria-label="Buscar aluno presente por nome, matrícula ou turma"
                placeholder="Buscar aluno ou matrícula..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white py-2 pr-3 pl-9 text-sm font-medium text-[#141812] placeholder:text-[#525B4E] focus:border-[#141812] focus:outline-2 focus:outline-[#BCE34A]"
              />
            </div>
          </div>

          <div
            data-testid={TEST_IDS.presencas.byClassList}
            className="mt-4 space-y-4"
          >
            {isLoading ? (
              <div
                role="status"
                className="nb-mono rounded-lg border border-[#D2DBD0] bg-[#F3F6EF] p-6 text-center text-sm font-bold text-[#525B4E]"
              >
                Carregando lista de presenças por turma...
              </div>
            ) : classGroups.length === 0 ? (
              <div
                role="status"
                className="rounded-lg border-[1.5px] border-dashed border-[#1C211A] bg-[#F3F6EF] p-6 text-center text-sm font-bold text-[#525B4E]"
              >
                Nenhum aluno presente registrado na Portaria para os filtros selecionados.
              </div>
            ) : (
              classGroups.map((group, groupIdx) => (
                <section
                  key={group.className}
                  aria-label={`Turma ${group.className}`}
                  className="overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-[#FBFDF9]"
                >
                  {/* Class Group Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b-[1.5px] border-[#1C211A] bg-[#EFF7D4] px-4 py-2.5">
                    <div className="flex items-center gap-2">
                      <span className="nb-mono inline-flex h-6 min-w-[28px] items-center justify-center rounded border border-[#141812] bg-[#141812] px-1.5 text-[11px] font-extrabold text-[#BCE34A]">
                        {String(groupIdx + 1).padStart(2, '0')}
                      </span>
                      <h4 className="text-sm font-extrabold tracking-tight text-[#141812] sm:text-base">
                        Turma: {group.className}
                      </h4>
                    </div>

                    <span className="nb-mono inline-flex items-center gap-1 rounded-full border border-[#141812] bg-[#BCE34A] px-3 py-0.5 text-xs font-extrabold text-[#141812]">
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{group.students.length} presente(s)</span>
                    </span>
                  </div>

                  {/* Students inside this Class */}
                  <div className="divide-y divide-[#D2DBD0] bg-white px-4">
                    {group.students.map((student, studentIdx) => (
                      <article
                        key={`${student.studentId}-${student.effectiveShift}`}
                        className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="nb-mono text-xs font-bold text-[#525B4E]">
                              #{String(studentIdx + 1).padStart(2, '0')}
                            </span>
                            <span className="truncate text-sm font-extrabold text-[#141812]">
                              {student.studentName}
                            </span>
                            <span className="nb-mono rounded border border-[#C9D2C5] bg-[#F3F6EF] px-2 py-0.5 text-[11px] font-bold text-[#141812]">
                              Matrícula: {student.enrollment}
                            </span>
                            <span className="nb-mono rounded border border-[#141812] bg-[#EFF7D4] px-2 py-0.5 text-[11px] font-bold text-[#141812]">
                              Turno: {SHIFT_LABELS[student.effectiveShift]}
                            </span>
                          </div>
                        </div>

                        <div className="nb-mono flex flex-wrap items-center gap-2 text-xs font-bold">
                          <span className="inline-flex items-center gap-1 rounded-lg border border-[#1C211A] bg-[#F3F6EF] px-2.5 py-1 text-[#141812]">
                            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>
                              Entrada: {formatTimePtBr(student.checkedInAt)}
                            </span>
                          </span>

                          <span
                            className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-extrabold ${
                              student.attendanceMethod === 'face'
                                ? 'border-[#141812] bg-[#BCE34A] text-[#141812]'
                                : 'border-[#1C211A] bg-white text-[#141812]'
                            }`}
                          >
                            {student.attendanceMethod === 'face'
                              ? 'Facial 128D'
                              : 'Busca Manual'}
                          </span>
                        </div>
                      </article>
                    ))}
                  </div>
                </section>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

export default PresencasDashboardPage;
