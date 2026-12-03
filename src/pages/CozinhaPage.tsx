import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  ChefHat,
  Clock,
  Filter,
  Search,
  Sparkles,
  Users,
  Utensils,
} from 'lucide-react';
import {
  TEST_IDS,
  type KitchenDashboardCounts,
  type KitchenDashboardData,
  type KitchenRosterRow,
} from '../domain/contracts';
import { getLocalDateString } from '../domain/dateShift';
import { filterKitchenRosterRows } from '../domain/kitchenSummary';
import {
  SHIFT_FILTER_LABELS,
  SHIFT_LABELS,
  SNACK_STATUS_LABELS,
  type ShiftFilter,
  type SnackStatus,
} from '../domain/types';
import { schoolService } from '../services/schoolService';

const EMPTY_COUNTS: KitchenDashboardCounts = {
  presentCount: 0,
  requestedForecastCount: 0,
  deliveredNormalCount: 0,
  deliveredExceptionalCount: 0,
  deliveredTotalCount: 0,
  pendingCount: 0,
};

function formatTimePtBr(iso?: string): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  const hours = String(parsed.getHours()).padStart(2, '0');
  const minutes = String(parsed.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

function getSnackBadgeClasses(status: SnackStatus): string {
  switch (status) {
    case 'delivered':
      return 'border-[1.5px] border-[#141812] bg-[#BCE34A] text-[#141812] shadow-[0_1px_0_#141812]';
    case 'requested':
      return 'border border-[#1C211A] bg-[#EFF7D4] text-[#141812]';
    case 'exceptional':
      return 'border border-[#92400E] bg-[#FEF3C7] text-[#78350F]';
    case 'not_requested':
    default:
      return 'border border-[#C9D2C5] bg-[#F3F6EF] text-[#525B4E]';
  }
}

function getSnackStatusDisplay(status: SnackStatus): string {
  switch (status) {
    case 'requested':
      return `${SNACK_STATUS_LABELS.requested} (Pendente)`;
    case 'delivered':
      return SNACK_STATUS_LABELS.delivered;
    case 'exceptional':
      return SNACK_STATUS_LABELS.exceptional;
    case 'not_requested':
    default:
      return SNACK_STATUS_LABELS.not_requested;
  }
}

export function CozinhaPage() {
  const [selectedDate, setSelectedDate] = useState<string>(() =>
    getLocalDateString(),
  );
  const [shiftFilter, setShiftFilter] = useState<ShiftFilter>('todos');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<SnackStatus | 'todos'>(
    'todos',
  );
  const [dashboard, setDashboard] = useState<KitchenDashboardData>(() => ({
    date: getLocalDateString(),
    shiftFilter: 'todos',
    counts: EMPTY_COUNTS,
    rows: [],
  }));
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [dateWarning, setDateWarning] = useState<string | null>(null);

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
          ? 'Selecione uma data válida para visualizar o painel.'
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
      setDateWarning('Não foi possível carregar os dados para a data informada.');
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
    const handleFocus = () => {
      void loadDashboard();
    };
    window.addEventListener('focus', handleFocus);
    return () => {
      unsubscribe?.();
      window.removeEventListener('focus', handleFocus);
    };
  }, [loadDashboard]);

  const filteredRows: KitchenRosterRow[] = useMemo(
    () =>
      filterKitchenRosterRows(dashboard.rows, {
        query: searchQuery,
        snackStatus: statusFilter,
      }),
    [dashboard.rows, searchQuery, statusFilter],
  );

  const { counts } = dashboard;

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Header & Main Filters */}
      <section className="overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-white shadow-[0_2px_0_#1C211A]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D2DBD0] bg-[#F3F6EF] px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-2">
            <span className="nb-mono inline-flex items-center rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#141812] uppercase">
              MÓDULO 03
            </span>
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              PREVISÃO OPERACIONAL &amp; CONTROLE DE INSUMOS
            </span>
          </div>
          <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
            SYNC · TEMPO REAL
          </span>
        </div>

        <div className="p-4 sm:p-6">
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border-[1.5px] border-[#141812] bg-[#BCE34A] text-[#141812] shadow-[0_1px_0_#141812]">
                  <ChefHat className="h-5 w-5 shrink-0" aria-hidden="true" />
                </div>
                <h2 className="truncate text-lg font-black tracking-tight text-[#141812] sm:text-xl">
                  Painel da Cozinha
                </h2>
              </div>
              <p className="mt-1.5 text-sm text-[#525B4E]">
                Previsão de preparo e acompanhamento em tempo real de presenças e
                retiradas de lanche.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="cozinha-date-input"
                  className="nb-mono flex items-center gap-1.5 text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
                >
                  <Calendar
                    className="h-3.5 w-3.5 text-[#141812]"
                    aria-hidden="true"
                  />
                  <span>Data Operacional</span>
                </label>
                <input
                  id="cozinha-date-input"
                  type="date"
                  data-testid={TEST_IDS.cozinha.dateInput}
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  className="nb-mono min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-[#F3F6EF] px-3 py-2 text-xs font-bold text-[#141812] focus:bg-white focus:outline-2 focus:outline-[#141812]"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="cozinha-shift-filter"
                  className="nb-mono flex items-center gap-1.5 text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
                >
                  <Filter
                    className="h-3.5 w-3.5 text-[#141812]"
                    aria-hidden="true"
                  />
                  <span>Filtro de Turno</span>
                </label>
                <select
                  id="cozinha-shift-filter"
                  data-testid={TEST_IDS.cozinha.shiftFilter}
                  value={shiftFilter}
                  onChange={(e) => setShiftFilter(e.target.value as ShiftFilter)}
                  className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-[#F3F6EF] px-3 py-2 text-sm font-bold text-[#141812] focus:bg-white focus:outline-2 focus:outline-[#141812]"
                >
                  <option value="todos">{SHIFT_FILTER_LABELS.todos}</option>
                  <option value="manha">{SHIFT_FILTER_LABELS.manha}</option>
                  <option value="tarde">{SHIFT_FILTER_LABELS.tarde}</option>
                  <option value="integral">{SHIFT_FILTER_LABELS.integral}</option>
                </select>
              </div>
            </div>
          </div>

          {dateWarning && (
            <div
              role="status"
              className="mt-4 flex items-center gap-2 rounded-lg border-[1.5px] border-[#92400E] bg-[#FEF3C7] px-3.5 py-2.5 text-xs font-bold text-[#78350F]"
            >
              <AlertCircle
                className="h-4 w-4 shrink-0 text-[#92400E]"
                aria-hidden="true"
              />
              <span>{dateWarning}</span>
            </div>
          )}
        </div>
      </section>

      {/* KPI Cards */}
      <section
        aria-label="Indicadores da Cozinha"
        className="grid grid-cols-2 gap-3 lg:grid-cols-4 sm:gap-4"
      >
        <article
          data-testid={TEST_IDS.cozinha.kpiPresentes}
          className="flex flex-col justify-between rounded-xl border-[1.5px] border-[#1C211A] bg-white p-4 shadow-[0_2px_0_#1C211A]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[#D2DBD0] pb-2">
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              Presentes
            </span>
            <span className="nb-mono inline-flex items-center gap-1 rounded border border-[#1C211A] bg-[#F3F6EF] px-1.5 py-0.5 text-[10px] font-bold text-[#141812]">
              <Users className="h-3 w-3 shrink-0" aria-hidden="true" />
              PORTARIA
            </span>
          </div>
          <p className="nb-mono mt-3 text-3xl font-black tracking-tight text-[#141812] tabular-nums">
            {counts.presentCount}
          </p>
          <div className="mt-3 flex items-center justify-between gap-2 border-t border-[#D2DBD0] pt-2">
            <p className="text-xs font-medium text-[#525B4E]">
              Check-ins registrados na portaria
            </p>
            <span className="nb-mono rounded border border-[#C9D2C5] bg-[#F3F6EF] px-1.5 py-0.5 text-[10px] font-bold text-[#525B4E]">
              01
            </span>
          </div>
        </article>

        <article
          data-testid={TEST_IDS.cozinha.kpiSolicitados}
          className="flex flex-col justify-between rounded-xl border-[1.5px] border-[#1C211A] bg-[#EFF7D4] p-4 shadow-[0_2px_0_#1C211A]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[#1C211A]/20 pb-2">
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#141812] uppercase">
              Lanches Solicitados
            </span>
            <span className="nb-mono inline-flex items-center gap-1 rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold text-[#141812]">
              <Utensils className="h-3 w-3 shrink-0" aria-hidden="true" />
              META
            </span>
          </div>
          <p className="nb-mono mt-3 text-3xl font-black tracking-tight text-[#141812] tabular-nums">
            {counts.requestedForecastCount}
          </p>
          <div className="mt-3 flex items-center justify-between gap-2 border-t border-[#1C211A]/20 pt-2">
            <p className="text-xs font-semibold text-[#141812]">
              Previsão oficial da portaria
            </p>
            <span className="nb-mono rounded border border-[#141812] bg-white px-1.5 py-0.5 text-[10px] font-bold text-[#141812]">
              02
            </span>
          </div>
        </article>

        <article
          data-testid={TEST_IDS.cozinha.kpiEntregues}
          className="flex flex-col justify-between rounded-xl border-[1.5px] border-[#1C211A] bg-white p-4 shadow-[0_2px_0_#1C211A]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[#D2DBD0] pb-2">
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              Entregues
            </span>
            <span className="nb-mono inline-flex items-center gap-1 rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold text-[#141812]">
              <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
              BAIXA
            </span>
          </div>
          <p className="nb-mono mt-3 text-3xl font-black tracking-tight text-[#141812] tabular-nums">
            {counts.deliveredTotalCount}
          </p>
          <div className="mt-3 flex items-center justify-between gap-2 border-t border-[#D2DBD0] pt-2">
            <p className="nb-mono text-[11px] font-semibold text-[#525B4E]">
              Normais: {counts.deliveredNormalCount} • Excepcionais:{' '}
              {counts.deliveredExceptionalCount}
            </p>
            <span className="nb-mono rounded border border-[#C9D2C5] bg-[#F3F6EF] px-1.5 py-0.5 text-[10px] font-bold text-[#525B4E]">
              03
            </span>
          </div>
        </article>

        <article
          data-testid={TEST_IDS.cozinha.kpiPendentes}
          className="flex flex-col justify-between rounded-xl border-[1.5px] border-[#1C211A] bg-[#F3F6EF] p-4 shadow-[0_2px_0_#1C211A]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[#D2DBD0] pb-2">
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              Pendentes
            </span>
            <span className="nb-mono inline-flex items-center gap-1 rounded border border-[#1C211A] bg-[#EFF7D4] px-1.5 py-0.5 text-[10px] font-bold text-[#141812]">
              <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
              FILA
            </span>
          </div>
          <p className="nb-mono mt-3 text-3xl font-black tracking-tight text-[#141812] tabular-nums">
            {counts.pendingCount}
          </p>
          <div className="mt-3 flex items-center justify-between gap-2 border-t border-[#D2DBD0] pt-2">
            <p className="text-xs font-medium text-[#525B4E]">
              Aguardando retirada no refeitório
            </p>
            <span className="nb-mono rounded border border-[#C9D2C5] bg-white px-1.5 py-0.5 text-[10px] font-bold text-[#525B4E]">
              04
            </span>
          </div>
        </article>
      </section>

      {/* Roster Section */}
      <section className="overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-white shadow-[0_2px_0_#1C211A]">
        <div className="flex flex-col gap-3 border-b border-[#D2DBD0] bg-[#F3F6EF] p-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div>
            <div className="flex items-center gap-2">
              <span className="nb-mono rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold text-[#141812] uppercase">
                MATRIZ NOMINAL
              </span>
              <h3 className="text-base font-extrabold tracking-tight text-[#141812]">
                Relação Nominal do Dia
              </h3>
            </div>
            <p className="nb-mono mt-1 text-[11px] font-semibold text-[#525B4E]">
              Exibindo {filteredRows.length} de {dashboard.rows.length}{' '}
              registro(s)
            </p>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative min-w-0 flex-1 sm:w-64">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#525B4E]"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Buscar aluno na lista da cozinha"
                placeholder="Filtrar por nome, matrícula ou turma..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white pr-3 pl-9 text-sm font-medium text-[#141812] placeholder:text-[#525B4E] focus:outline-2 focus:outline-[#141812]"
              />
            </div>

            <select
              aria-label="Filtrar por status do lanche"
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as SnackStatus | 'todos')
              }
              className="min-h-[44px] rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-bold text-[#141812] focus:outline-2 focus:outline-[#141812]"
            >
              <option value="todos">Todos os status</option>
              <option value="requested">Solicitado (Pendente)</option>
              <option value="delivered">Entregue</option>
              <option value="exceptional">Liberação excepcional</option>
              <option value="not_requested">Não solicitado</option>
            </select>
          </div>
        </div>

        <div className="p-4 sm:p-6">
          <div className="rounded-xl border-2 border-[#BCE34A] bg-[#F5FAEC] p-1.5">
            <div
              data-testid={TEST_IDS.cozinha.rosterList}
              className="overflow-hidden rounded-lg border-[1.5px] border-[#1C211A] bg-white divide-y divide-[#D2DBD0]"
            >
              {isLoading ? (
                <p className="nb-mono py-8 text-center text-xs font-bold tracking-wider text-[#525B4E] uppercase">
                  Carregando relação da cozinha...
                </p>
              ) : filteredRows.length === 0 ? (
                <div className="bg-[#F3F6EF]/60 p-6 text-center">
                  <p className="text-sm font-semibold text-[#525B4E]">
                    Nenhum registro de presença ou lanche encontrado para os filtros
                    selecionados.
                  </p>
                </div>
              ) : (
                <ul className="divide-y divide-[#D2DBD0]">
                  {filteredRows.map((row) => (
                    <li
                      key={`${row.studentId}-${row.date}-${row.effectiveShift}`}
                      className="flex flex-col gap-2 px-4 py-3.5 transition-colors hover:bg-[#F3F6EF]/60 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-[#141812] break-words">
                            {row.studentName}
                          </span>
                          <span className="nb-mono inline-flex items-center rounded border border-[#C9D2C5] bg-[#F3F6EF] px-2 py-0.5 text-[11px] font-bold text-[#141812]">
                            Matrícula: {row.enrollment}
                          </span>
                          {row.className && (
                            <span className="nb-mono inline-flex items-center rounded border border-[#C9D2C5] bg-white px-2 py-0.5 text-[11px] font-bold text-[#525B4E]">
                              {row.className}
                            </span>
                          )}
                          <span className="nb-mono inline-flex items-center rounded border border-[#141812] bg-[#EFF7D4] px-2 py-0.5 text-[10px] font-bold tracking-wider text-[#141812] uppercase">
                            {SHIFT_LABELS[row.effectiveShift]}
                          </span>
                        </div>

                        <div className="nb-mono mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#525B4E]">
                          <span>
                            Presença:{' '}
                            <strong className="font-bold text-[#141812]">
                              {row.present
                                ? `Presente (${formatTimePtBr(row.checkedInAt)})`
                                : 'Sem check-in na portaria'}
                            </strong>
                          </span>
                          {row.deliveredAt && (
                            <span>
                              Retirada:{' '}
                              <strong className="font-bold text-[#141812]">
                                {formatTimePtBr(row.deliveredAt)}
                              </strong>
                            </span>
                          )}
                          {row.exceptionalNote && (
                            <span className="inline-flex items-center gap-1 rounded border border-[#92400E] bg-[#FEF3C7] px-1.5 py-0.5 text-[10px] font-bold text-[#78350F]">
                              <Sparkles
                                className="h-3 w-3 shrink-0"
                                aria-hidden="true"
                              />
                              <span>Obs: {row.exceptionalNote}</span>
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <span
                          className={`nb-mono inline-flex items-center rounded-full px-3 py-1 text-[11px] font-bold tracking-wide ${getSnackBadgeClasses(row.snackStatus)}`}
                        >
                          {getSnackStatusDisplay(row.snackStatus)}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

export default CozinhaPage;
