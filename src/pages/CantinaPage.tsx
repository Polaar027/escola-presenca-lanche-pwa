import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
} from 'react';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  ChefHat,
  Clock,
  Filter,
  Radio,
  Search,
  Sparkles,
  Upload,
  Utensils,
} from 'lucide-react';
import { E2EEConnectionCard } from '../components/E2EEConnectionCard';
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
  type SnackStatus,
} from '../domain/types';
import {
  decryptBackupPayload,
  isEncryptedEnvelope,
} from '../services/crypto/localTransferCrypto';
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

type CantinaSnackFilter = 'todos_lanche' | 'requested' | 'delivered' | 'exceptional';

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
      return 'Vai lanchar (Aguardando retirada)';
    case 'delivered':
      return 'Lanche entregue';
    case 'exceptional':
      return 'Liberação excepcional';
    case 'not_requested':
    default:
      return 'Não solicitado';
  }
}

function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Conteúdo do arquivo inválido.'));
      }
    };
    reader.onerror = () => {
      reject(new Error('Falha ao ler o arquivo selecionado.'));
    };
    reader.readAsText(file, 'utf-8');
  });
}

export function CantinaPage() {
  const [selectedDate, setSelectedDate] = useState<string>(() =>
    getLocalDateString(),
  );
  const [shiftFilter, setShiftFilter] = useState<ShiftFilter>('todos');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [snackSubFilter, setSnackSubFilter] =
    useState<CantinaSnackFilter>('todos_lanche');
  const [dashboard, setDashboard] = useState<KitchenDashboardData>(() => ({
    date: getLocalDateString(),
    shiftFilter: 'todos',
    counts: EMPTY_COUNTS,
    rows: [],
  }));
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [dateWarning, setDateWarning] = useState<string | null>(null);

  // Optional sync drawer state (6-digit code / file import for separate Cantina device)
  const [showSyncDrawer, setShowSyncDrawer] = useState<boolean>(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [passphrase, setPassphrase] = useState<string>('');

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
          ? 'Selecione uma data válida para visualizar a lista da cantina.'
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

  // Automatic Zero-Knowledge E2EE real-time sync every 3.5 seconds
  const { config: syncConfig } = useE2EESync({
    enabled: true,
    intervalMs: 3500,
    onMerged: () => {
      void loadDashboard();
    },
  });

  // STRICT CANTINA RULE: Only students who are going to eat snack (snackStatus !== 'not_requested')
  const snackOnlyRows = useMemo<KitchenRosterRow[]>(() => {
    return dashboard.rows.filter((row) => row.snackStatus !== 'not_requested');
  }, [dashboard.rows]);

  const filteredSnackRows = useMemo<KitchenRosterRow[]>(() => {
    const normQuery = normalizeText(searchQuery);
    return snackOnlyRows.filter((row) => {
      if (
        snackSubFilter !== 'todos_lanche' &&
        row.snackStatus !== snackSubFilter
      ) {
        return false;
      }
      if (!normQuery) {
        return true;
      }
      const normName = normalizeText(row.studentName);
      const normClass = normalizeText(row.className);
      const normEnrollment = normalizeText(row.enrollment);
      return (
        normName.includes(normQuery) ||
        normClass.includes(normQuery) ||
        normEnrollment.includes(normQuery)
      );
    });
  }, [snackOnlyRows, snackSubFilter, searchQuery]);

  const { counts } = dashboard;

  const handleImportPackage = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setSyncError(null);
    setSyncMessage(null);
    try {
      const rawText = await readFileAsText(file);
      const jsonToImport = isEncryptedEnvelope(rawText)
        ? await decryptBackupPayload(rawText, passphrase)
        : rawText;
      const summary = await schoolService.importBackupJson(
        jsonToImport,
        'merge',
      );
      setSyncMessage(
        `Lista atualizada com sucesso (${summary.snacksImported} registros de lanche sincronizados).`,
      );
      await loadDashboard();
    } catch (err) {
      setSyncError(
        err instanceof Error
          ? err.message
          : 'Não foi possível importar o pacote na cantina.',
      );
    }
  };

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Header Filters & Optional Connection Drawer Toggle */}
      <section className="rounded-xl border-[1.5px] border-[#1C211A] bg-white p-4 shadow-[0_2px_0_rgba(20,24,18,0.08)] sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#D2DBD0] pb-2.5">
          <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
            CANTINA · PREVISÃO DE PREPARO &amp; LISTA DO LANCHE
          </span>
          <button
            type="button"
            data-testid={TEST_IDS.cantina.syncToggleBtn}
            onClick={() => setShowSyncDrawer((prev) => !prev)}
            className={`nb-mono inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-3 py-1 text-[11px] font-bold transition-colors ${
              syncConfig
                ? 'border-[#141812] bg-[#EFF7D4] text-[#141812] hover:bg-[#BCE34A]'
                : 'border-[#1C211A] bg-[#F3F6EF] text-[#141812] hover:bg-[#EFF7D4]'
            }`}
          >
            <Radio className="h-3.5 w-3.5 text-[#141812]" aria-hidden="true" />
            <span>
              {showSyncDrawer
                ? 'Ocultar Conexão'
                : syncConfig
                  ? 'Conectado E2EE · Gerenciar'
                  : 'Conectar Cantina (Código de 6 Dígitos)'}
            </span>
          </button>
        </div>

        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <ChefHat
                className="h-5 w-5 shrink-0 text-[#141812]"
                aria-hidden="true"
              />
              <h2 className="truncate text-lg font-extrabold tracking-tight text-[#141812] sm:text-xl">
                Controle de Lanches do Dia
              </h2>
            </div>
            <p className="mt-1 text-sm font-medium text-[#525B4E]">
              Exibe apenas os números de preparo e os alunos que confirmaram ou retiraram lanche.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label
                htmlFor={TEST_IDS.cozinha.dateInput}
                className="nb-mono flex items-center gap-1.5 text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
              >
                <Calendar
                  className="h-3.5 w-3.5 text-[#141812]"
                  aria-hidden="true"
                />
                <span>DATA DO LANCHE</span>
              </label>
              <input
                id={TEST_IDS.cozinha.dateInput}
                data-testid={TEST_IDS.cozinha.dateInput}
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="nb-mono min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-bold text-[#141812] focus:border-[#141812] focus:outline-2 focus:outline-[#BCE34A]"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor={TEST_IDS.cozinha.shiftFilter}
                className="nb-mono flex items-center gap-1.5 text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
              >
                <Filter
                  className="h-3.5 w-3.5 text-[#141812]"
                  aria-hidden="true"
                />
                <span>TURNO</span>
              </label>
              <select
                id={TEST_IDS.cozinha.shiftFilter}
                data-testid={TEST_IDS.cozinha.shiftFilter}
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

        {/* Discrete Connection Drawer for Separate Cantina Tablet/Monitor */}
        {showSyncDrawer && (
          <div className="mt-4 space-y-3">
            <E2EEConnectionCard
              mode="client"
              defaultClientRole="cantina"
              onPaired={() => {
                void loadDashboard();
              }}
            />

            <div className="rounded-xl border border-[#C9D2C5] bg-[#F3F6EF] p-3">
              <p className="text-xs font-extrabold text-[#141812]">
                Alternativa Offline · Importar Pacote do Dia (.json / .escola.json)
              </p>
              <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="Chave local (se criptografado)"
                  aria-label="Chave de descriptografia local"
                  className="min-h-[40px] flex-1 rounded-lg border border-[#1C211A] bg-white px-2.5 py-1.5 text-xs font-medium text-[#141812]"
                />
                <label className="inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-1.5 rounded-lg border-[1.5px] border-[#141812] bg-[#BCE34A] px-3 py-1.5 text-xs font-extrabold text-[#141812] shadow-[0_1px_0_#141812] hover:bg-[#AEE026]">
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Carregar Arquivo</span>
                  <input
                    type="file"
                    accept=".json,application/json"
                    onChange={(e) => {
                      void handleImportPackage(e);
                    }}
                    className="sr-only"
                  />
                </label>
              </div>
            </div>

            {syncMessage && (
              <p
                role="status"
                className="rounded-lg border border-[#141812] bg-[#EFF7D4] px-3 py-1.5 text-xs font-bold text-[#141812]"
              >
                {syncMessage}
              </p>
            )}
            {syncError && (
              <p
                role="alert"
                className="rounded-lg border border-[#991B1B] bg-[#FEE2E2] px-3 py-1.5 text-xs font-bold text-[#450A0A]"
              >
                {syncError}
              </p>
            )}
          </div>
        )}
      </section>

      {/* Big Snack Numbers (KPI Cards) */}
      <section
        aria-label="Números do lanche para a cantina"
        className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4"
      >
        {/* 01: Vão Lanchar / Previsão (Solicitados) */}
        <div
          data-testid={TEST_IDS.cozinha.kpiSolicitados}
          className="rounded-xl border-[1.5px] border-[#1C211A] bg-[#EFF7D4] p-4 shadow-[0_2px_0_rgba(20,24,18,0.08)]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#141812] uppercase">
              VÃO LANCHAR (PREVISÃO)
            </span>
            <span className="nb-mono inline-flex items-center gap-1 rounded-full border border-[#141812] bg-[#BCE34A] px-2 py-0.5 text-[10px] font-extrabold text-[#141812]">
              <Utensils className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>PREPARO</span>
            </span>
          </div>
          <p className="nb-mono mt-2 text-4xl font-black tracking-tight text-[#141812] tabular-nums">
            {counts.requestedForecastCount}
          </p>
          <div className="mt-2 flex items-center justify-between gap-2 border-t border-[#141812]/20 pt-2">
            <p className="text-xs font-bold text-[#141812]">
              Total de lanches solicitados na entrada
            </p>
            <span className="nb-mono rounded border border-[#141812] bg-white px-1.5 py-0.5 text-[10px] font-bold text-[#141812]">
              01
            </span>
          </div>
        </div>

        {/* 02: Faltam Retirar (Pendentes) */}
        <div
          data-testid={TEST_IDS.cozinha.kpiPendentes}
          className="rounded-xl border-[1.5px] border-[#1C211A] bg-white p-4 shadow-[0_2px_0_rgba(20,24,18,0.08)]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              AGUARDANDO RETIRADA
            </span>
            <span className="nb-mono inline-flex items-center gap-1 rounded-full border border-[#92400E] bg-[#FEF3C7] px-2 py-0.5 text-[10px] font-extrabold text-[#78350F]">
              <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>FILA</span>
            </span>
          </div>
          <p className="nb-mono mt-2 text-4xl font-black tracking-tight text-[#141812] tabular-nums">
            {counts.pendingCount}
          </p>
          <div className="mt-2 flex items-center justify-between gap-2 border-t border-[#D2DBD0] pt-2">
            <p className="text-xs font-medium text-[#525B4E]">
              Alunos que pediram e ainda vão retirar
            </p>
            <span className="nb-mono rounded border border-[#C9D2C5] bg-[#F3F6EF] px-1.5 py-0.5 text-[10px] font-bold text-[#525B4E]">
              02
            </span>
          </div>
        </div>

        {/* 03: Já Retiraram (Entregues) */}
        <div
          data-testid={TEST_IDS.cozinha.kpiEntregues}
          className="rounded-xl border-[1.5px] border-[#1C211A] bg-white p-4 shadow-[0_2px_0_rgba(20,24,18,0.08)]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              LANCHES ENTREGUES
            </span>
            <span className="nb-mono inline-flex items-center gap-1 rounded-full border border-[#141812] bg-[#BCE34A] px-2 py-0.5 text-[10px] font-extrabold text-[#141812]">
              <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>BAIXA</span>
            </span>
          </div>
          <p className="nb-mono mt-2 text-4xl font-black tracking-tight text-[#141812] tabular-nums">
            {counts.deliveredTotalCount}
          </p>
          <div className="mt-2 flex items-center justify-between gap-2 border-t border-[#D2DBD0] pt-2">
            <p className="nb-mono text-xs font-bold text-[#141812]">
              <span>Normais: {counts.deliveredNormalCount}</span>
              {' · '}
              <span>Excepcionais: {counts.deliveredExceptionalCount}</span>
            </p>
            <span className="nb-mono rounded border border-[#C9D2C5] bg-[#F3F6EF] px-1.5 py-0.5 text-[10px] font-bold text-[#525B4E]">
              03
            </span>
          </div>
        </div>
      </section>

      {/* Roster of ONLY Students Who Will Eat Snack */}
      <div className="rounded-xl border-2 border-[#BCE34A] bg-[#F5FAEC] p-1.5 shadow-[0_2px_0_rgba(20,24,18,0.08)]">
        <section className="rounded-lg border-[1.5px] border-[#1C211A] bg-white p-4 sm:p-5">
          <div className="flex flex-col gap-3 border-b border-[#D2DBD0] pb-4 md:flex-row md:items-center md:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="nb-mono rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-extrabold text-[#141812]">
                  LISTA DO LANCHE
                </span>
                <h3 className="text-base font-extrabold tracking-tight text-[#141812]">
                  Alunos que Vão Lanchar
                </h3>
                <span
                  data-testid={TEST_IDS.cantina.rosterOnlySnackCount}
                  className="nb-mono rounded-full border border-[#141812] bg-[#EFF7D4] px-2.5 py-0.5 text-xs font-extrabold text-[#141812]"
                >
                  {filteredSnackRows.length} aluno(s)
                </span>
              </div>
              <p className="nb-mono mt-1 text-xs font-medium text-[#525B4E]">
                Exibe exclusivamente alunos com lanche solicitado ou entregue (data: {dashboard.date})
              </p>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#525B4E]"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  aria-label="Buscar aluno na lista do lanche"
                  placeholder="Buscar por nome ou turma..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white py-2 pr-3 pl-9 text-sm font-medium text-[#141812] placeholder:text-[#525B4E] focus:border-[#141812] focus:outline-2 focus:outline-[#BCE34A]"
                />
              </div>

              <select
                aria-label="Filtrar por situação do lanche"
                value={snackSubFilter}
                onChange={(e) =>
                  setSnackSubFilter(e.target.value as CantinaSnackFilter)
                }
                className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-bold text-[#141812] focus:border-[#141812] focus:outline-2 focus:outline-[#BCE34A]"
              >
                <option value="todos_lanche">Todos que vão lanchar</option>
                <option value="requested">Aguardando retirada (Pendentes)</option>
                <option value="delivered">Já retiraram (Entregues)</option>
                <option value="exceptional">Liberação excepcional</option>
              </select>
            </div>
          </div>

          <div
            data-testid={TEST_IDS.cozinha.rosterList}
            className="mt-4 divide-y divide-[#D2DBD0]"
          >
            {isLoading ? (
              <div
                role="status"
                className="nb-mono rounded-lg border border-[#D2DBD0] bg-[#F3F6EF] p-6 text-center text-sm font-bold text-[#525B4E]"
              >
                Carregando lista de lanches da cantina...
              </div>
            ) : filteredSnackRows.length === 0 ? (
              <div
                role="status"
                className="rounded-lg border-[1.5px] border-dashed border-[#1C211A] bg-[#F3F6EF] p-6 text-center text-sm font-bold text-[#525B4E]"
              >
                Nenhum aluno confirmado para o lanche nesta data/turno até o momento.
              </div>
            ) : (
              filteredSnackRows.map((row: KitchenRosterRow, index: number) => (
                <article
                  key={`${row.studentId}-${row.effectiveShift}`}
                  className="flex flex-col gap-3 py-3.5 transition-colors first:pt-1 last:pb-1 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="nb-mono inline-flex h-6 min-w-[28px] items-center justify-center rounded border border-[#141812] bg-[#F3F6EF] px-1.5 text-[11px] font-extrabold text-[#141812]">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <h4 className="truncate text-sm font-extrabold text-[#141812] sm:text-base">
                        {row.studentName}
                      </h4>
                      <span className="nb-mono inline-flex items-center rounded border border-[#1C211A] bg-[#F3F6EF] px-2 py-0.5 text-xs font-bold text-[#141812]">
                        Turma: {row.className}
                      </span>
                      <span className="nb-mono inline-flex items-center rounded border border-[#141812] bg-[#EFF7D4] px-2 py-0.5 text-xs font-bold text-[#141812]">
                        {SHIFT_LABELS[row.effectiveShift]}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`nb-mono inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-extrabold ${getSnackBadgeClasses(
                        row.snackStatus,
                      )}`}
                    >
                      {row.isExceptional && (
                        <Sparkles
                          className="h-3.5 w-3.5 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      <span>{getSnackStatusDisplay(row.snackStatus)}</span>
                      {row.deliveredAt && (
                        <span className="opacity-85">
                          ({formatTimePtBr(row.deliveredAt)})
                        </span>
                      )}
                    </span>
                  </div>
                </article>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

export default CantinaPage;
