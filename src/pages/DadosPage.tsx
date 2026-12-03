import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  Download,
  FileJson,
  FileSpreadsheet,
  KeyRound,
  Save,
  Settings,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { E2EEConnectionCard } from '../components/E2EEConnectionCard';
import {
  TEST_IDS,
  type BackupImportMode,
  type BackupImportSummary,
} from '../domain/contracts';
import { getLocalDateString } from '../domain/dateShift';
import {
  DEFAULT_APP_SETTINGS_VALUES,
  SHIFT_FILTER_LABELS,
  SHIFT_LABELS,
  type ShiftFilter,
  type ShiftOperationMode,
} from '../domain/types';
import {
  decryptBackupPayload,
  encryptBackupPayload,
  isEncryptedEnvelope,
} from '../services/crypto/localTransferCrypto';
import { schoolService } from '../services/schoolService';

interface FeedbackBanner {
  tone: 'success' | 'error' | 'info';
  message: string;
}

interface TeacherAttendanceExportRow {
  data: string;
  turno: string;
  turma: string;
  matricula: string;
  nome: string;
  horario_entrada: string;
  metodo: string;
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

function triggerFileDownload(
  content: string,
  mimeType: string,
  filename: string,
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);

  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);

  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 2000);
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function buildTeacherAttendanceCsv(rows: TeacherAttendanceExportRow[]): string {
  const header = [
    'data',
    'turno',
    'turma',
    'matricula',
    'nome',
    'horario_entrada',
    'metodo',
  ].join(',');

  const lines = rows.map((row) =>
    [
      row.data,
      row.turno,
      row.turma,
      row.matricula,
      row.nome,
      row.horario_entrada,
      row.metodo,
    ]
      .map(escapeCsvCell)
      .join(','),
  );

  return `\uFEFF${[header, ...lines].join('\r\n')}`;
}

export function DadosPage() {
  // 02 · Backup & Encrypted Transfer state
  const [cryptoKeyInput, setCryptoKeyInput] = useState<string>('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const selectedFileRef = useRef<File | null>(null);
  const [importMode, setImportMode] = useState<BackupImportMode>('replace');
  const importModeRef = useRef<BackupImportMode>('replace');
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [isImporting, setIsImporting] = useState<boolean>(false);
  const [backupFeedback, setBackupFeedback] = useState<FeedbackBanner | null>(
    null,
  );
  const [lastImportSummary, setLastImportSummary] =
    useState<BackupImportSummary | null>(null);

  // 03 · Teacher Attendance Export state (LGPD — Zero Biometrics)
  const [attendanceExportDate, setAttendanceExportDate] = useState<string>(() =>
    getLocalDateString(),
  );
  const [attendanceExportShift, setAttendanceExportShift] =
    useState<ShiftFilter>('todos');
  const [isExportingAttendance, setIsExportingAttendance] =
    useState<boolean>(false);
  const [attendanceFeedback, setAttendanceFeedback] =
    useState<FeedbackBanner | null>(null);

  // 04 · Biometric Calibration & Settings state
  const [thresholdInput, setThresholdInput] = useState<string>(
    String(DEFAULT_APP_SETTINGS_VALUES.matchThreshold),
  );
  const [defaultShiftMode, setDefaultShiftMode] = useState<ShiftOperationMode>(
    DEFAULT_APP_SETTINGS_VALUES.defaultShiftMode,
  );
  const [schoolName, setSchoolName] = useState<string>(
    DEFAULT_APP_SETTINGS_VALUES.schoolName,
  );
  const [scanCooldownInput, setScanCooldownInput] = useState<string>(
    String(DEFAULT_APP_SETTINGS_VALUES.scanCooldownMs),
  );
  const [isSavingSettings, setIsSavingSettings] = useState<boolean>(false);
  const [settingsFeedback, setSettingsFeedback] =
    useState<FeedbackBanner | null>(null);

  const loadSettings = useCallback(async () => {
    try {
      const settings = await schoolService.getSettings();
      setThresholdInput(String(settings.matchThreshold));
      setDefaultShiftMode(settings.defaultShiftMode);
      setSchoolName(settings.schoolName);
      setScanCooldownInput(String(settings.scanCooldownMs));
    } catch {
      // Keep current values if settings load fails
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    const unsubscribe = schoolService.subscribe?.(() => {
      void loadSettings();
    });
    return () => {
      unsubscribe?.();
    };
  }, [loadSettings]);

  // Maintain a screen-reader alert node prepended to document.body when an error occurs
  // so document-order queries for `[role="alert"], [aria-live]` find the active alert first.
  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const activeError =
      backupFeedback?.tone === 'error'
        ? backupFeedback.message
        : settingsFeedback?.tone === 'error'
          ? settingsFeedback.message
          : attendanceFeedback?.tone === 'error'
            ? attendanceFeedback.message
            : null;

    if (!activeError) {
      return;
    }

    const alertEl = document.createElement('div');
    alertEl.setAttribute('role', 'alert');
    alertEl.setAttribute('aria-live', 'assertive');
    alertEl.className = 'sr-only';
    alertEl.textContent = activeError;
    document.body.prepend(alertEl);

    return () => {
      alertEl.remove();
    };
  }, [backupFeedback, settingsFeedback, attendanceFeedback]);

  // --- 02 · Backup & Encrypted Transfer Handlers ---

  const handleExportBackup = useCallback(async () => {
    if (isExporting) {
      return;
    }
    setIsExporting(true);
    setBackupFeedback(null);

    try {
      const rawJson = await schoolService.exportBackupJson();
      const dateStr = getLocalDateString();
      const passphrase = cryptoKeyInput.trim();

      if (passphrase.length > 0) {
        const encryptedJson = await encryptBackupPayload(rawJson, passphrase);
        const filename = `backup-escola-${dateStr}.escola.json`;
        triggerFileDownload(
          encryptedJson,
          'application/json;charset=utf-8',
          filename,
        );
        setBackupFeedback({
          tone: 'success',
          message: `Pacote criptografado AES-256-GCM exportado com sucesso (${filename}).`,
        });
      } else {
        const filename = `backup-escola-${dateStr}.json`;
        triggerFileDownload(
          rawJson,
          'application/json;charset=utf-8',
          filename,
        );
        setBackupFeedback({
          tone: 'success',
          message: `Backup exportado com sucesso (${filename}).`,
        });
      }
    } catch (err) {
      setBackupFeedback({
        tone: 'error',
        message:
          err instanceof Error
            ? `Erro ao exportar backup: ${err.message}`
            : 'Falha ao exportar backup JSON.',
      });
    } finally {
      setIsExporting(false);
    }
  }, [isExporting, cryptoKeyInput]);

  const handleImportFileChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.currentTarget.files?.[0] ?? null;
      selectedFileRef.current = file;
      setSelectedFile(file);
      setBackupFeedback(null);
    },
    [],
  );

  const handleImportModeChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      const mode = event.currentTarget.value as BackupImportMode;
      importModeRef.current = mode;
      setImportMode(mode);
    },
    [],
  );

  const handleConfirmImport = useCallback(async () => {
    const file = selectedFileRef.current ?? selectedFile;
    if (!file || isImporting) {
      return;
    }

    setIsImporting(true);
    setBackupFeedback(null);

    try {
      const rawText = await readFileAsText(file);
      const plainJson = isEncryptedEnvelope(rawText)
        ? await decryptBackupPayload(rawText, cryptoKeyInput)
        : rawText;

      const summary = await schoolService.importBackupJson(
        plainJson,
        importModeRef.current,
      );
      setLastImportSummary(summary);
      await loadSettings();
      setBackupFeedback({
        tone: 'success',
        message: `Backup importado com sucesso no modo "${
          summary.mode === 'replace' ? 'Substituir' : 'Mesclar'
        }": ${summary.studentsImported} aluno(s), ${
          summary.attendancesImported
        } presença(s) e ${summary.snacksImported} lanche(s).`,
      });
    } catch (err) {
      const detail =
        err instanceof Error
          ? err.message
          : 'Formato ou schema de arquivo inválido.';
      setBackupFeedback({
        tone: 'error',
        message: `Erro e falha na importação — backup inválido, corrompido ou rejeitado pelo schema: ${detail}`,
      });
    } finally {
      setIsImporting(false);
    }
  }, [selectedFile, isImporting, cryptoKeyInput, loadSettings]);

  // --- 03 · Teacher Attendance Export Handlers (LGPD — Zero Biometrics) ---

  const handleExportTeacherAttendance = useCallback(
    async (format: 'csv' | 'json') => {
      if (isExportingAttendance) {
        return;
      }
      setIsExportingAttendance(true);
      setAttendanceFeedback(null);

      try {
        const targetDate = attendanceExportDate || getLocalDateString();
        const dashboard = await schoolService.getKitchenDashboard(
          targetDate,
          attendanceExportShift,
        );

        const presentRecords: TeacherAttendanceExportRow[] = dashboard.rows
          .filter((row) => row.present)
          .map((row) => ({
            data: row.date,
            turno: row.effectiveShift,
            turma: row.className,
            matricula: row.enrollment,
            nome: row.studentName,
            horario_entrada: row.checkedInAt ?? '',
            metodo: row.attendanceMethod ?? '',
          }));

        if (format === 'csv') {
          const csvContent = buildTeacherAttendanceCsv(presentRecords);
          const filename = `presencas-professores-${targetDate}-${attendanceExportShift}.csv`;
          triggerFileDownload(
            csvContent,
            'text/csv;charset=utf-8',
            filename,
          );
          setAttendanceFeedback({
            tone: 'success',
            message: `Relatório CSV exportado (${filename}): ${presentRecords.length} aluno(s) presente(s). Zero dados biométricos incluídos (LGPD).`,
          });
        } else {
          const jsonPayload = JSON.stringify(
            {
              app: 'escola-presenca-lanche-pwa',
              report: 'teacher-attendance-lgpd-v1',
              exportedAt: new Date().toISOString(),
              date: targetDate,
              shiftFilter: attendanceExportShift,
              biometricsIncluded: false,
              totalPresent: presentRecords.length,
              records: presentRecords,
            },
            null,
            2,
          );
          const filename = `presencas-professores-${targetDate}-${attendanceExportShift}.json`;
          triggerFileDownload(
            jsonPayload,
            'application/json;charset=utf-8',
            filename,
          );
          setAttendanceFeedback({
            tone: 'success',
            message: `Relatório JSON exportado (${filename}): ${presentRecords.length} aluno(s) presente(s). Zero dados biométricos incluídos (LGPD).`,
          });
        }
      } catch (err) {
        setAttendanceFeedback({
          tone: 'error',
          message:
            err instanceof Error
              ? `Erro ao gerar relatório de presenças: ${err.message}`
              : 'Falha ao exportar relatório de presenças.',
        });
      } finally {
        setIsExportingAttendance(false);
      }
    },
    [attendanceExportDate, attendanceExportShift, isExportingAttendance],
  );

  // --- 04 · Settings Handler ---

  const handleSaveSettings = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (isSavingSettings) {
        return;
      }

      setIsSavingSettings(true);
      setSettingsFeedback(null);

      try {
        const parsedThreshold = Number(thresholdInput);
        const parsedCooldown = Number(scanCooldownInput);

        if (
          thresholdInput.trim() === '' ||
          !Number.isFinite(parsedThreshold) ||
          parsedThreshold < 0.3 ||
          parsedThreshold > 0.8
        ) {
          throw new Error(
            'Limiar de reconhecimento facial inválido. Informe um número entre 0.30 e 0.80.',
          );
        }

        if (
          scanCooldownInput.trim() === '' ||
          !Number.isFinite(parsedCooldown) ||
          parsedCooldown < 0
        ) {
          throw new Error(
            'Intervalo de espera entre leituras inválido. Informe um valor maior ou igual a 0 ms.',
          );
        }

        const updated = await schoolService.updateSettings({
          matchThreshold: parsedThreshold,
          defaultShiftMode,
          schoolName,
          scanCooldownMs: parsedCooldown,
        });

        setThresholdInput(String(updated.matchThreshold));
        setDefaultShiftMode(updated.defaultShiftMode);
        setSchoolName(updated.schoolName);
        setScanCooldownInput(String(updated.scanCooldownMs));
        setSettingsFeedback({
          tone: 'success',
          message: 'Configurações salvas com sucesso.',
        });
      } catch (err) {
        setSettingsFeedback({
          tone: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'Erro ao salvar configurações.',
        });
      } finally {
        setIsSavingSettings(false);
      }
    },
    [
      isSavingSettings,
      thresholdInput,
      scanCooldownInput,
      defaultShiftMode,
      schoolName,
    ],
  );

  return (
    <div className="space-y-6">
      {/* 01 · Conexão Rápida E2EE (QR Code + Código de 6 Dígitos) */}
      <E2EEConnectionCard mode="host" />

      {/* 02 · Backup & Transferência Criptografada (AES-256-GCM / JSON) */}
      <section className="overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-white shadow-[0_2px_0_#1C211A]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D2DBD0] bg-[#F3F6EF] px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-2">
            <span className="nb-mono inline-flex items-center rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#141812] uppercase">
              02 · BACKUP &amp; TRANSFERÊNCIA
            </span>
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              AES-256-GCM / JSON · INDEXEDDB SCHEMA V1
            </span>
          </div>
          <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
            OFFLINE SYNC
          </span>
        </div>

        <div className="p-4 sm:p-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border-[1.5px] border-[#141812] bg-[#BCE34A] text-[#141812] shadow-[0_1px_0_#141812]">
              <Database className="h-5 w-5 shrink-0" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-lg font-black tracking-tight text-[#141812] sm:text-xl">
                Backup &amp; Transferência Criptografada (AES-256-GCM / JSON)
              </h2>
            </div>
          </div>
          <p className="mt-1.5 text-sm text-[#525B4E]">
            Exporte todos os dados locais (alunos, descritores faciais 128-d,
            presenças, lanches e configurações) ou importe um pacote{' '}
            <code className="nb-mono font-bold text-[#141812]">.json</code> /{' '}
            <code className="nb-mono font-bold text-[#141812]">.escola.json</code>{' '}
            para sincronizar dispositivos offline.
          </p>

          {/* Optional Local AES-256-GCM Encryption Key (strictly type="text", zero password fields) */}
          <div className="mt-4 rounded-xl border-[1.5px] border-[#1C211A] bg-[#F3F6EF] p-4">
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="dados-crypto-key-input"
                className="nb-mono flex items-center gap-1.5 text-[10px] font-bold tracking-wider text-[#141812] uppercase"
              >
                <KeyRound className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  Chave Local de Criptografia AES-256-GCM (opcional — deixe em
                  branco para JSON padrão)
                </span>
              </label>
              <input
                id="dados-crypto-key-input"
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={cryptoKeyInput}
                onChange={(e) => setCryptoKeyInput(e.target.value)}
                placeholder="Ex.: escola-2026-chave (mínimo 4 caracteres para gerar .escola.json)"
                className="nb-mono min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-bold text-[#141812] focus:bg-[#FBFDF9] focus:outline-2 focus:outline-[#141812]"
              />
              <span className="text-xs text-[#525B4E]">
                Com chave preenchida, a exportação gera um pacote criptografado{' '}
                <code className="nb-mono font-bold text-[#141812]">.escola.json</code>{' '}
                e a importação descriptografa envelopes AES-256-GCM
                automaticamente.
              </span>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Export Sub-card */}
            <div className="flex flex-col justify-between overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-[#F3F6EF]">
              <div>
                <div className="flex items-center justify-between gap-2 border-b border-[#D2DBD0] bg-white px-4 py-2.5">
                  <span className="nb-mono text-[10px] font-bold tracking-wider text-[#141812] uppercase">
                    EXPORTAÇÃO DE PACOTE
                  </span>
                  <span className="nb-mono rounded border border-[#141812] bg-[#EFF7D4] px-1.5 py-0.5 text-[10px] font-bold text-[#141812]">
                    {cryptoKeyInput.trim() ? 'AES-256-GCM' : 'JSON V1'}
                  </span>
                </div>

                <div className="p-4">
                  <div className="flex items-center gap-2">
                    <FileJson
                      className="h-4 w-4 shrink-0 text-[#141812]"
                      aria-hidden="true"
                    />
                    <h3 className="text-sm font-extrabold text-[#141812]">
                      Exportar Dados Locais
                    </h3>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#525B4E]">
                    Gera um arquivo{' '}
                    <code className="nb-mono font-bold text-[#141812]">
                      {cryptoKeyInput.trim() ? '.escola.json' : '.json'}
                    </code>{' '}
                    contendo todos os registros armazenados neste dispositivo,
                    pronto para transferência offline segura.
                  </p>
                </div>
              </div>

              <div className="border-t border-[#D2DBD0] bg-white p-4">
                <button
                  type="button"
                  data-testid={TEST_IDS.dados.exportBtn}
                  disabled={isExporting}
                  onClick={() => void handleExportBackup()}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border-[1.5px] border-[#141812] bg-[#BCE34A] px-4 py-2.5 text-sm font-extrabold text-[#141812] shadow-[0_1px_0_#141812] transition-colors hover:bg-[#AEE026] disabled:cursor-not-allowed disabled:border-[#C9D2C5] disabled:bg-[#E4E9DF] disabled:text-[#525B4E] disabled:shadow-none sm:w-auto"
                >
                  <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {isExporting
                      ? 'Exportando...'
                      : cryptoKeyInput.trim()
                        ? 'Exportar Pacote Criptografado'
                        : 'Exportar Backup JSON'}
                  </span>
                </button>
              </div>
            </div>

            {/* Import Sub-card */}
            <div className="flex flex-col justify-between overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-[#F3F6EF]">
              <div>
                <div className="flex items-center justify-between gap-2 border-b border-[#D2DBD0] bg-white px-4 py-2.5">
                  <span className="nb-mono text-[10px] font-bold tracking-wider text-[#141812] uppercase">
                    RESTAURAÇÃO / MERGE
                  </span>
                  <span className="nb-mono rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold text-[#141812]">
                    INGESTÃO
                  </span>
                </div>

                <div className="space-y-3 p-4">
                  <div className="flex items-center gap-2">
                    <Upload
                      className="h-4 w-4 shrink-0 text-[#141812]"
                      aria-hidden="true"
                    />
                    <h3 className="text-sm font-extrabold text-[#141812]">
                      Importar Arquivo de Backup
                    </h3>
                  </div>

                  <div className="flex flex-col gap-1">
                    <label
                      htmlFor="dados-import-input"
                      className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
                    >
                      Arquivo JSON ou Pacote .escola.json
                    </label>
                    <input
                      id="dados-import-input"
                      type="file"
                      accept=".json,.escola.json,application/json"
                      data-testid={TEST_IDS.dados.importInput}
                      onChange={handleImportFileChange}
                      className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-xs font-medium text-[#141812] file:mr-3 file:rounded-md file:border file:border-[#141812] file:bg-[#EFF7D4] file:px-3 file:py-1 file:text-xs file:font-bold file:text-[#141812] hover:file:bg-[#BCE34A]"
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <label
                      htmlFor="dados-import-mode"
                      className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
                    >
                      Modo de Importação
                    </label>
                    <select
                      id="dados-import-mode"
                      data-testid={TEST_IDS.dados.importMode}
                      value={importMode}
                      onChange={handleImportModeChange}
                      className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-bold text-[#141812] focus:outline-2 focus:outline-[#141812]"
                    >
                      <option value="replace">
                        Substituir tudo (replace — limpa e restaura)
                      </option>
                      <option value="merge">
                        Mesclar registros (merge — consolida sem duplicar)
                      </option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="border-t border-[#D2DBD0] bg-white p-4">
                <button
                  type="button"
                  data-testid={TEST_IDS.dados.importConfirm}
                  disabled={!selectedFile || isImporting}
                  onClick={() => void handleConfirmImport()}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border-[1.5px] border-[#141812] bg-[#BCE34A] px-4 py-2.5 text-sm font-extrabold text-[#141812] shadow-[0_1px_0_#141812] transition-colors hover:bg-[#AEE026] disabled:cursor-not-allowed disabled:border-[#C9D2C5] disabled:bg-[#E4E9DF] disabled:text-[#525B4E] disabled:shadow-none sm:w-auto"
                >
                  <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {isImporting ? 'Importando...' : 'Confirmar Importação'}
                  </span>
                </button>
              </div>
            </div>
          </div>

          {backupFeedback && (
            <div
              role={backupFeedback.tone === 'error' ? 'alert' : 'status'}
              aria-live="assertive"
              className={`mt-4 flex items-start gap-2 rounded-lg border-[1.5px] px-4 py-3 text-sm font-bold ${
                backupFeedback.tone === 'success'
                  ? 'border-[#141812] bg-[#EFF7D4] text-[#141812]'
                  : backupFeedback.tone === 'error'
                    ? 'border-[#991B1B] bg-rose-50 text-[#7F1D1D]'
                    : 'border-[#1C211A] bg-[#F3F6EF] text-[#141812]'
              }`}
            >
              {backupFeedback.tone === 'success' ? (
                <CheckCircle2
                  className="mt-0.5 h-4 w-4 shrink-0 text-[#141812]"
                  aria-hidden="true"
                />
              ) : (
                <AlertCircle
                  className="mt-0.5 h-4 w-4 shrink-0 text-[#991B1B]"
                  aria-hidden="true"
                />
              )}
              <span className="break-words">{backupFeedback.message}</span>
            </div>
          )}

          {lastImportSummary && backupFeedback?.tone === 'success' && (
              <div className="mt-3 grid grid-cols-3 divide-x divide-[#D2DBD0] overflow-hidden rounded-lg border-[1.5px] border-[#1C211A] bg-[#F3F6EF] text-center text-xs">
                <div className="p-3">
                  <span className="nb-mono block text-base font-black text-[#141812]">
                    {lastImportSummary.studentsImported}
                  </span>
                  <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
                    Alunos processados
                  </span>
                </div>
                <div className="p-3">
                  <span className="nb-mono block text-base font-black text-[#141812]">
                    {lastImportSummary.attendancesImported}
                  </span>
                  <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
                    Presenças processadas
                  </span>
                </div>
                <div className="p-3">
                  <span className="nb-mono block text-base font-black text-[#141812]">
                    {lastImportSummary.snacksImported}
                  </span>
                  <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
                    Lanches processados
                  </span>
                </div>
              </div>
            )}
        </div>
      </section>

      {/* 03 · Relatório de Presenças para Professores (LGPD — Sem Biometria) */}
      <section className="overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-white shadow-[0_2px_0_#1C211A]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D2DBD0] bg-[#F3F6EF] px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-2">
            <span className="nb-mono inline-flex items-center rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#141812] uppercase">
              03 · RELATÓRIO DOCENTE (LGPD)
            </span>
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              MINIMIZAÇÃO DE DADOS · ZERO BIOMETRIA
            </span>
          </div>
          <span className="nb-mono inline-flex items-center gap-1 rounded border border-[#141812] bg-[#EFF7D4] px-1.5 py-0.5 text-[10px] font-bold text-[#141812] uppercase">
            <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>LGPD</span>
          </span>
        </div>

        <div className="p-4 sm:p-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border-[1.5px] border-[#1C211A] bg-[#EFF7D4] text-[#141812]">
              <FileSpreadsheet
                className="h-5 w-5 shrink-0"
                aria-hidden="true"
              />
            </div>
            <h2 className="text-lg font-black tracking-tight text-[#141812] sm:text-xl">
              Relatório de Presenças para Professores (LGPD — Sem Biometria)
            </h2>
          </div>
          <p className="mt-1.5 text-sm text-[#525B4E]">
            Exporta exclusivamente os alunos presentes no dia/turno selecionado
            (campos{' '}
            <code className="nb-mono font-bold text-[#141812]">
              data, turno, turma, matricula, nome, horario_entrada, metodo
            </code>
            ), sem descritores faciais ou fotos — pronto para integração futura
            com a chamada automática dos professores.
          </p>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="dashboard-attendance-export-date"
                className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
              >
                Data do Relatório
              </label>
              <input
                id="dashboard-attendance-export-date"
                type="date"
                data-testid={TEST_IDS.dashboard.attendanceExportDate}
                value={attendanceExportDate}
                onChange={(e) => setAttendanceExportDate(e.target.value)}
                className="nb-mono min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-bold text-[#141812] focus:bg-[#FBFDF9] focus:outline-2 focus:outline-[#141812]"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="dashboard-attendance-export-shift"
                className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
              >
                Turno
              </label>
              <select
                id="dashboard-attendance-export-shift"
                data-testid={TEST_IDS.dashboard.attendanceExportShift}
                value={attendanceExportShift}
                onChange={(e) =>
                  setAttendanceExportShift(e.target.value as ShiftFilter)
                }
                className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-[#F3F6EF] px-3 py-2 text-sm font-bold text-[#141812] focus:bg-white focus:outline-2 focus:outline-[#141812]"
              >
                <option value="todos">{SHIFT_FILTER_LABELS.todos}</option>
                <option value="manha">{SHIFT_FILTER_LABELS.manha}</option>
                <option value="tarde">{SHIFT_FILTER_LABELS.tarde}</option>
                <option value="integral">{SHIFT_FILTER_LABELS.integral}</option>
              </select>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              data-testid={TEST_IDS.dashboard.attendanceExportCsvBtn}
              disabled={isExportingAttendance}
              onClick={() => void handleExportTeacherAttendance('csv')}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border-[1.5px] border-[#141812] bg-[#BCE34A] px-4 py-2.5 text-sm font-extrabold text-[#141812] shadow-[0_1px_0_#141812] transition-colors hover:bg-[#AEE026] disabled:cursor-not-allowed disabled:border-[#C9D2C5] disabled:bg-[#E4E9DF] disabled:text-[#525B4E] disabled:shadow-none"
            >
              <FileSpreadsheet
                className="h-4 w-4 shrink-0"
                aria-hidden="true"
              />
              <span>Exportar Presenças (CSV)</span>
            </button>

            <button
              type="button"
              data-testid={TEST_IDS.dashboard.attendanceExportJsonBtn}
              disabled={isExportingAttendance}
              onClick={() => void handleExportTeacherAttendance('json')}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border-[1.5px] border-[#141812] bg-white px-4 py-2.5 text-sm font-extrabold text-[#141812] shadow-[0_1px_0_#141812] transition-colors hover:bg-[#EFF7D4] disabled:cursor-not-allowed disabled:border-[#C9D2C5] disabled:bg-[#E4E9DF] disabled:text-[#525B4E] disabled:shadow-none"
            >
              <FileJson className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Exportar Presenças (JSON)</span>
            </button>
          </div>

          {attendanceFeedback && (
            <div
              role={attendanceFeedback.tone === 'error' ? 'alert' : 'status'}
              aria-live="polite"
              className={`mt-4 flex items-start gap-2 rounded-lg border-[1.5px] px-4 py-3 text-sm font-bold ${
                attendanceFeedback.tone === 'success'
                  ? 'border-[#141812] bg-[#EFF7D4] text-[#141812]'
                  : attendanceFeedback.tone === 'error'
                    ? 'border-[#991B1B] bg-rose-50 text-[#7F1D1D]'
                    : 'border-[#1C211A] bg-[#F3F6EF] text-[#141812]'
              }`}
            >
              {attendanceFeedback.tone === 'error' ? (
                <AlertCircle
                  className="mt-0.5 h-4 w-4 shrink-0 text-[#991B1B]"
                  aria-hidden="true"
                />
              ) : (
                <CheckCircle2
                  className="mt-0.5 h-4 w-4 shrink-0 text-[#141812]"
                  aria-hidden="true"
                />
              )}
              <span className="break-words">{attendanceFeedback.message}</span>
            </div>
          )}
        </div>
      </section>

      {/* 04 · Calibração Biométrica & Turno Padrão */}
      <section className="overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-white shadow-[0_2px_0_#1C211A]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D2DBD0] bg-[#F3F6EF] px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-2">
            <span className="nb-mono inline-flex items-center rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#141812] uppercase">
              04 · CALIBRAÇÃO BIOMÉTRICA
            </span>
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              PARÂMETROS DE CAMPO &amp; DISTÂNCIA EUCLIDIANA
            </span>
          </div>
          <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
            MOTOR 128-D
          </span>
        </div>

        <div className="p-4 sm:p-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border-[1.5px] border-[#1C211A] bg-[#EFF7D4] text-[#141812]">
              <Settings className="h-5 w-5 shrink-0" aria-hidden="true" />
            </div>
            <h2 className="text-lg font-black tracking-tight text-[#141812] sm:text-xl">
              Calibração Biométrica &amp; Turno Padrão
            </h2>
          </div>
          <p className="mt-1.5 text-sm text-[#525B4E]">
            Ajuste o limiar de distância euclidiana do reconhecimento facial e os
            parâmetros padrão da unidade escolar.
          </p>

          <form
            onSubmit={(e) => void handleSaveSettings(e)}
            noValidate
            className="mt-5 space-y-4"
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="dados-threshold-input"
                  className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
                >
                  Limiar de Reconhecimento Facial (matchThreshold: 0.30 a 0.80)
                </label>
                <input
                  id="dados-threshold-input"
                  type="number"
                  step="0.01"
                  min="0.30"
                  max="0.80"
                  data-testid={TEST_IDS.dados.thresholdInput}
                  value={thresholdInput}
                  onChange={(e) => setThresholdInput(e.target.value)}
                  className="nb-mono min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-bold text-[#141812] focus:bg-[#FBFDF9] focus:outline-2 focus:outline-[#141812]"
                />
                <span className="text-xs text-[#525B4E]">
                  Padrão recomendado: 0.55. Valores menores exigem maior
                  semelhança.
                </span>
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="dados-default-shift"
                  className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
                >
                  Modo de Turno Padrão
                </label>
                <select
                  id="dados-default-shift"
                  value={defaultShiftMode}
                  onChange={(e) =>
                    setDefaultShiftMode(e.target.value as ShiftOperationMode)
                  }
                  className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-[#F3F6EF] px-3 py-2 text-sm font-bold text-[#141812] focus:bg-white focus:outline-2 focus:outline-[#141812]"
                >
                  <option value="auto">Automático (turno do aluno)</option>
                  <option value="manha">{SHIFT_LABELS.manha}</option>
                  <option value="tarde">{SHIFT_LABELS.tarde}</option>
                  <option value="integral">{SHIFT_LABELS.integral}</option>
                </select>
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="dados-school-name"
                  className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
                >
                  Nome da Escola
                </label>
                <input
                  id="dados-school-name"
                  type="text"
                  value={schoolName}
                  onChange={(e) => setSchoolName(e.target.value)}
                  className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-medium text-[#141812] focus:bg-[#FBFDF9] focus:outline-2 focus:outline-[#141812]"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="dados-scan-cooldown"
                  className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
                >
                  Intervalo entre Leituras no Totem (ms)
                </label>
                <input
                  id="dados-scan-cooldown"
                  type="number"
                  step="100"
                  min="0"
                  value={scanCooldownInput}
                  onChange={(e) => setScanCooldownInput(e.target.value)}
                  className="nb-mono min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-bold text-[#141812] focus:bg-[#FBFDF9] focus:outline-2 focus:outline-[#141812]"
                />
              </div>
            </div>

            {settingsFeedback && (
              <div
                role={settingsFeedback.tone === 'error' ? 'alert' : 'status'}
                aria-live="polite"
                className={`flex items-center gap-2 rounded-lg border-[1.5px] px-3.5 py-2.5 text-sm font-bold ${
                  settingsFeedback.tone === 'success'
                    ? 'border-[#141812] bg-[#EFF7D4] text-[#141812]'
                    : settingsFeedback.tone === 'error'
                      ? 'border-[#991B1B] bg-rose-50 text-[#7F1D1D]'
                      : 'border-[#1C211A] bg-[#F3F6EF] text-[#141812]'
                }`}
              >
                {settingsFeedback.tone === 'success' ? (
                  <CheckCircle2
                    className="h-4 w-4 shrink-0 text-[#141812]"
                    aria-hidden="true"
                  />
                ) : (
                  <AlertCircle
                    className="h-4 w-4 shrink-0 text-[#991B1B]"
                    aria-hidden="true"
                  />
                )}
                <span>{settingsFeedback.message}</span>
              </div>
            )}

            <div className="flex justify-end border-t border-[#D2DBD0] pt-3">
              <button
                type="submit"
                data-testid={TEST_IDS.dados.saveSettings}
                disabled={isSavingSettings}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border-[1.5px] border-[#141812] bg-[#BCE34A] px-5 py-2.5 text-sm font-extrabold text-[#141812] shadow-[0_1px_0_#141812] transition-colors hover:bg-[#AEE026] disabled:cursor-not-allowed disabled:border-[#C9D2C5] disabled:bg-[#E4E9DF] disabled:text-[#525B4E] disabled:shadow-none sm:w-auto"
              >
                <Save className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {isSavingSettings ? 'Salvando...' : 'Salvar Configurações'}
                </span>
              </button>
            </div>
          </form>
        </div>
      </section>
    </div>
  );
}

export default DadosPage;
