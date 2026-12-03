import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  HardDrive,
  KeyRound,
  ShieldCheck,
  Upload,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { E2EEConnectionCard } from '../components/E2EEConnectionCard';
import {
  TEST_IDS,
  type BackupImportMode,
  type BackupImportSummary,
} from '../domain/contracts';
import { getLocalDateString } from '../domain/dateShift';
import {
  decryptBackupPayload,
  encryptBackupPayload,
  isEncryptedEnvelope,
} from '../services/crypto/localTransferCrypto';
import { schoolService } from '../services/schoolService';
import {
  getDeviceDefaultPortal,
  setDeviceDefaultPortal,
  type DeviceDefaultPortal,
} from '../services/sync/cloudRealtimeSync';

interface FeedbackBanner {
  tone: 'success' | 'error' | 'info';
  message: string;
}

interface LocalDeviceSummary {
  cachedStudentsCount: number;
  todayAttendancesCount: number;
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

function triggerFileDownload(content: string, filename: string): void {
  const blob = new Blob([content], {
    type: 'application/json;charset=utf-8',
  });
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

export function ConfiguracoesPage() {
  const [devicePortal, setDevicePortal] = useState<DeviceDefaultPortal>(() =>
    getDeviceDefaultPortal(),
  );

  // Local encrypted/plain backup state
  const [passphrase, setPassphrase] = useState<string>('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const selectedFileRef = useRef<File | null>(null);
  const [importMode, setImportMode] = useState<BackupImportMode>('merge');
  const importModeRef = useRef<BackupImportMode>('merge');
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [isImporting, setIsImporting] = useState<boolean>(false);
  const [backupFeedback, setBackupFeedback] = useState<FeedbackBanner | null>(
    null,
  );
  const [lastImportSummary, setLastImportSummary] =
    useState<BackupImportSummary | null>(null);

  // Read-only local device summary
  const [summary, setSummary] = useState<LocalDeviceSummary>({
    cachedStudentsCount: 0,
    todayAttendancesCount: 0,
  });
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  const loadLocalSummary = useCallback(async () => {
    try {
      const today = getLocalDateString();
      const [students, dashboard] = await Promise.all([
        schoolService.listStudents(),
        schoolService.getKitchenDashboard(today, 'todos'),
      ]);
      setSummary({
        cachedStudentsCount: students.length,
        todayAttendancesCount: dashboard.counts.presentCount,
      });
    } catch {
      // Keep previous counts if IndexedDB is temporarily unavailable
    }
  }, []);

  useEffect(() => {
    void loadLocalSummary();
  }, [loadLocalSummary]);

  useEffect(() => {
    const unsubscribe = schoolService.subscribe?.(() => {
      void loadLocalSummary();
    });
    return () => {
      unsubscribe?.();
    };
  }, [loadLocalSummary]);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const handleExportBackup = useCallback(async () => {
    if (isExporting) {
      return;
    }
    setIsExporting(true);
    setBackupFeedback(null);

    try {
      const rawJson = await schoolService.exportBackupJson();
      const dateStr = getLocalDateString();
      const trimmedPassphrase = passphrase.trim();

      if (trimmedPassphrase.length > 0) {
        const encryptedPayload = await encryptBackupPayload(
          rawJson,
          trimmedPassphrase,
        );
        const filename = `transferencia-escola-${dateStr}.escola.json`;
        triggerFileDownload(encryptedPayload, filename);
        setBackupFeedback({
          tone: 'success',
          message: `Pacote criptografado (AES-256-GCM) exportado com sucesso (${filename}).`,
        });
      } else {
        const filename = `transferencia-escola-${dateStr}.json`;
        triggerFileDownload(rawJson, filename);
        setBackupFeedback({
          tone: 'success',
          message: `Backup JSON local exportado com sucesso (${filename}).`,
        });
      }
    } catch (err) {
      setBackupFeedback({
        tone: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Falha ao exportar arquivo de transferência.',
      });
    } finally {
      setIsExporting(false);
    }
  }, [isExporting, passphrase]);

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
        ? await decryptBackupPayload(rawText, passphrase)
        : rawText;

      const importSummary = await schoolService.importBackupJson(
        plainJson,
        importModeRef.current,
      );
      setLastImportSummary(importSummary);
      await loadLocalSummary();

      setBackupFeedback({
        tone: 'success',
        message: `Importação concluída no modo "${
          importSummary.mode === 'replace' ? 'Substituir' : 'Mesclar'
        }": ${importSummary.studentsImported} aluno(s), ${
          importSummary.attendancesImported
        } presença(s) e ${importSummary.snacksImported} lanche(s).`,
      });
    } catch (err) {
      const detail =
        err instanceof Error
          ? err.message
          : 'Arquivo inválido, corrompido ou chave incorreta.';
      setBackupFeedback({
        tone: 'error',
        message: `Falha na importação local: ${detail}`,
      });
    } finally {
      setIsImporting(false);
    }
  }, [isImporting, loadLocalSummary, passphrase, selectedFile]);

  return (
    <div className="space-y-6">
      {/* CARD 01 — Conexão Rápida E2EE (Código de 6 Dígitos ou QR Code) */}
      <E2EEConnectionCard
        mode="client"
        defaultClientRole="portaria"
        onPaired={() => {
          void loadLocalSummary();
        }}
      />

      {/* CARD 02 — Backup & Transferência Local (JSON ou AES-256-GCM) */}
      <section className="overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-white shadow-[0_2px_0_#1C211A]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D2DBD0] bg-[#F3F6EF] px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-2">
            <span className="nb-mono inline-flex items-center rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#141812] uppercase">
              02 · BACKUP &amp; LGPD
            </span>
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              JSON LOCAL OU CRIPTOGRAFADO AES-256-GCM
            </span>
          </div>
          <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
            TRANSFERÊNCIA OFFLINE
          </span>
        </div>

        <div className="space-y-5 p-4 sm:p-6">
          <div className="flex items-start gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border-[1.5px] border-[#141812] bg-[#EFF7D4] text-[#141812]">
              <ShieldCheck className="h-5 w-5 shrink-0" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-lg font-black tracking-tight text-[#141812] sm:text-xl">
                Backup &amp; Transferência Local de Dados
              </h2>
              <p className="mt-0.5 text-sm text-[#525B4E]">
                Exporte os registros deste aparelho para enviar ao Computador
                Central ou importe o pacote de alunos gerado pela secretaria.
                Opcionalmente, proteja o arquivo com criptografia local AES-256-GCM.
              </p>
            </div>
          </div>

          {/* Optional AES-256-GCM Passphrase Input (type="text" — 0 password inputs) */}
          <div className="rounded-xl border-[1.5px] border-[#1C211A] bg-[#F3F6EF] p-4">
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="config-passphrase-input"
                className="nb-mono flex items-center gap-1.5 text-[10px] font-bold tracking-wider text-[#141812] uppercase"
              >
                <KeyRound className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  Chave de criptografia local (opcional, mín. 4 caracteres —
                  AES-256-GCM)
                </span>
              </label>
              <input
                id="config-passphrase-input"
                type="text"
                autoComplete="off"
                data-testid={TEST_IDS.configuracoes.passphraseInput}
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="Deixe vazio para JSON simples ou informe uma chave para criptografar/descriptografar"
                className="nb-mono min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-medium text-[#141812] placeholder:text-[#7A8476] focus:outline-2 focus:outline-[#141812]"
              />
              <span className="text-xs text-[#525B4E]">
                A chave não é salva em disco nem enviada pela internet — é usada
                apenas na memória do navegador (PBKDF2-SHA256 + AES-GCM-256).
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Export Box */}
            <div className="flex flex-col justify-between overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-[#F3F6EF]">
              <div className="p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-extrabold text-[#141812]">
                    Exportar Pacote deste Aparelho
                  </h3>
                  <span className="nb-mono rounded border border-[#141812] bg-[#EFF7D4] px-1.5 py-0.5 text-[10px] font-bold text-[#141812]">
                    {passphrase.trim().length > 0 ? 'AES-256-GCM' : 'JSON V1'}
                  </span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-[#525B4E]">
                  {passphrase.trim().length > 0
                    ? 'Gera um arquivo .escola.json criptografado localmente para transferência segura (USB, WhatsApp local ou Wi-Fi).'
                    : 'Gera um arquivo .json padrão contendo os registros locais deste dispositivo.'}
                </p>
              </div>

              <div className="border-t border-[#D2DBD0] bg-white p-4">
                <button
                  type="button"
                  data-testid={TEST_IDS.configuracoes.exportBtn}
                  disabled={isExporting}
                  onClick={() => void handleExportBackup()}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border-[1.5px] border-[#141812] bg-[#BCE34A] px-4 py-2.5 text-sm font-extrabold text-[#141812] shadow-[0_1px_0_#141812] transition-colors hover:bg-[#AEE026] disabled:cursor-not-allowed disabled:border-[#C9D2C5] disabled:bg-[#E4E9DF] disabled:text-[#525B4E] disabled:shadow-none sm:w-auto"
                >
                  <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {isExporting
                      ? 'Exportando...'
                      : passphrase.trim().length > 0
                        ? 'Exportar Criptografado (.escola.json)'
                        : 'Exportar Backup JSON'}
                  </span>
                </button>
              </div>
            </div>

            {/* Import Box */}
            <div className="flex flex-col justify-between overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-[#F3F6EF]">
              <div className="space-y-3 p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-extrabold text-[#141812]">
                    Importar Pacote (JSON ou .escola.json)
                  </h3>
                  <span className="nb-mono rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold text-[#141812]">
                    AUTO-DETECT
                  </span>
                </div>

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="config-import-input"
                    className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
                  >
                    Arquivo de Transferência / Backup
                  </label>
                  <input
                    id="config-import-input"
                    type="file"
                    accept=".json,application/json"
                    data-testid={TEST_IDS.configuracoes.importInput}
                    onChange={handleImportFileChange}
                    className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-xs font-medium text-[#141812] file:mr-3 file:rounded-md file:border file:border-[#141812] file:bg-[#EFF7D4] file:px-3 file:py-1 file:text-xs file:font-bold file:text-[#141812] hover:file:bg-[#BCE34A]"
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="config-import-mode"
                    className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
                  >
                    Modo de Importação
                  </label>
                  <select
                    id="config-import-mode"
                    data-testid={TEST_IDS.configuracoes.importMode}
                    value={importMode}
                    onChange={handleImportModeChange}
                    className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-bold text-[#141812] focus:outline-2 focus:outline-[#141812]"
                  >
                    <option value="merge">
                      Mesclar registros (merge — consolida sem apagar)
                    </option>
                    <option value="replace">
                      Substituir tudo (replace — limpa e restaura)
                    </option>
                  </select>
                </div>
              </div>

              <div className="border-t border-[#D2DBD0] bg-white p-4">
                <button
                  type="button"
                  data-testid={TEST_IDS.configuracoes.importConfirm}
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
              className={`flex items-start gap-2 rounded-lg border-[1.5px] px-4 py-3 text-sm font-bold ${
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
            <div className="grid grid-cols-3 divide-x divide-[#D2DBD0] overflow-hidden rounded-lg border-[1.5px] border-[#1C211A] bg-[#F3F6EF] text-center text-xs">
              <div className="p-3">
                <span className="nb-mono block text-base font-black text-[#141812]">
                  {lastImportSummary.studentsImported}
                </span>
                <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
                  Alunos
                </span>
              </div>
              <div className="p-3">
                <span className="nb-mono block text-base font-black text-[#141812]">
                  {lastImportSummary.attendancesImported}
                </span>
                <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
                  Presenças
                </span>
              </div>
              <div className="p-3">
                <span className="nb-mono block text-base font-black text-[#141812]">
                  {lastImportSummary.snacksImported}
                </span>
                <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
                  Lanches
                </span>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* CARD 03 — Resumo Local do Aparelho (Somente Leitura) */}
      <section className="overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-white shadow-[0_2px_0_#1C211A]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D2DBD0] bg-[#F3F6EF] px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-2">
            <span className="nb-mono inline-flex items-center rounded border border-[#141812] bg-[#EFF7D4] px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#141812] uppercase">
              03 · RESUMO LOCAL
            </span>
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              SOMENTE LEITURA · SEM EXPOSIÇÃO DE CADASTROS
            </span>
          </div>
          <HardDrive className="h-4 w-4 text-[#525B4E]" aria-hidden="true" />
        </div>

        <div className="grid grid-cols-1 divide-y divide-[#D2DBD0] sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          <div className="p-4 sm:p-5">
            <span className="nb-mono block text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              Alunos em Cache Local
            </span>
            <span className="nb-mono mt-1 block text-2xl font-black text-[#141812]">
              {summary.cachedStudentsCount}
            </span>
            <span className="mt-0.5 block text-xs text-[#525B4E]">
              Armazenados no IndexedDB deste aparelho
            </span>
          </div>

          <div className="p-4 sm:p-5">
            <span className="nb-mono block text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              Presenças de Hoje
            </span>
            <span className="nb-mono mt-1 block text-2xl font-black text-[#141812]">
              {summary.todayAttendancesCount}
            </span>
            <span className="mt-0.5 block text-xs text-[#525B4E]">
              Registros locais prontos para sincronização
            </span>
          </div>

          <div className="p-4 sm:p-5">
            <span className="nb-mono block text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              Status de Rede
            </span>
            <div className="mt-1.5 flex items-center gap-2">
              {isOnline ? (
                <>
                  <Wifi className="h-5 w-5 text-[#141812]" aria-hidden="true" />
                  <span className="text-lg font-black text-[#141812]">
                    Online
                  </span>
                </>
              ) : (
                <>
                  <WifiOff
                    className="h-5 w-5 text-[#92400E]"
                    aria-hidden="true"
                  />
                  <span className="text-lg font-black text-[#78350F]">
                    Modo Offline
                  </span>
                </>
              )}
            </div>
            <span className="mt-0.5 block text-xs text-[#525B4E]">
              Operação 100% local e compatível com LGPD
            </span>
          </div>
        </div>
      </section>

      {/* CARD 04 — Modo Inicial deste Aparelho no Celular (PWA Instalado) */}
      <section className="overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-white shadow-[0_2px_0_#1C211A]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D2DBD0] bg-[#F3F6EF] px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-2">
            <span className="nb-mono inline-flex items-center rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#141812] uppercase">
              04 · MODO DO APARELHO (PWA)
            </span>
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              DEFINE QUAL TELA ABRE AO INICIAR O APP NO CELULAR
            </span>
          </div>
        </div>

        <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div>
            <p className="text-sm font-extrabold text-[#141812]">
              Função principal deste celular/tablet na escola
            </p>
            <p className="mt-0.5 text-xs text-[#525B4E]">
              Se este aparelho fica na cozinha, selecione &quot;Modo Cantina&quot; para que o aplicativo instalado na tela inicial abra direto em <code>/cantina</code>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setDevicePortal('portaria');
                setDeviceDefaultPortal('portaria');
              }}
              className={`min-h-[42px] rounded-lg border-[1.5px] px-3.5 py-2 text-xs font-extrabold transition-colors ${
                devicePortal === 'portaria'
                  ? 'border-[#141812] bg-[#BCE34A] text-[#141812] shadow-[0_1px_0_#141812]'
                  : 'border-[#1C211A] bg-[#F3F6EF] text-[#141812] hover:bg-[#EFF7D4]'
              }`}
            >
              Modo Portaria / Refeitório
            </button>

            <button
              type="button"
              onClick={() => {
                setDevicePortal('cantina');
                setDeviceDefaultPortal('cantina');
                window.location.assign('/cantina');
              }}
              className={`min-h-[42px] rounded-lg border-[1.5px] px-3.5 py-2 text-xs font-extrabold transition-colors ${
                devicePortal === 'cantina'
                  ? 'border-[#141812] bg-[#BCE34A] text-[#141812] shadow-[0_1px_0_#141812]'
                  : 'border-[#1C211A] bg-[#F3F6EF] text-[#141812] hover:bg-[#EFF7D4]'
              }`}
            >
              Modo Cantina (Abrir Cantina)
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

export default ConfiguracoesPage;
