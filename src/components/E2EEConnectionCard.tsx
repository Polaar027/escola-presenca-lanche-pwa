import { useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Link2,
  QrCode,
  Radio,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Unlink,
} from 'lucide-react';
import { TEST_IDS } from '../domain/contracts';
import {
  formatSixDigitCode,
  normalizeSixDigitCode,
  type SyncDeviceRole,
} from '../services/sync/e2eeRoomCrypto';
import {
  createDevicePairingSession,
  disconnectSyncConfig,
  pairDeviceWithSixDigitCode,
  revokePeerDevice,
  useE2EESync,
  type ActivePairingSession,
} from '../services/sync/e2eeSyncClient';
import { QrCodeSvg } from './QrCodeSvg';

interface E2EEConnectionCardProps {
  mode: 'host' | 'client';
  defaultClientRole?: 'portaria' | 'cantina';
  onPaired?: () => void;
}

const ROLE_LABELS: Record<string, string> = {
  coordenacao: 'Coordenação (PC)',
  portaria: 'Portaria / Refeitório',
  refeitorio: 'Refeitório',
  cantina: 'Cantina (Cozinha)',
};

function formatTimeShort(iso?: string | null): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  return `${String(parsed.getHours()).padStart(2, '0')}:${String(
    parsed.getMinutes(),
  ).padStart(2, '0')}`;
}

export function E2EEConnectionCard({
  mode,
  defaultClientRole = 'portaria',
  onPaired,
}: E2EEConnectionCardProps) {
  const { config, connectedDevices, syncStatus, lastSyncedAt, syncNow } =
    useE2EESync({
      enabled: true,
      intervalMs: 3500,
    });

  // Host state
  const [targetRole, setTargetRole] = useState<SyncDeviceRole>('portaria');
  const [pairingSession, setPairingSession] =
    useState<ActivePairingSession | null>(null);
  const [isCreatingPairing, setIsCreatingPairing] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  // Client state
  const [codeInput, setCodeInput] = useState('');
  const [deviceNameInput, setDeviceNameInput] = useState(
    defaultClientRole === 'cantina' ? 'Tablet Cantina' : 'Celular Portaria',
  );
  const [isPairingClient, setIsPairingClient] = useState(false);

  // Shared feedback
  const [isSyncingNow, setIsSyncingNow] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  const handleGeneratePairing = async (roleToUse: SyncDeviceRole = targetRole) => {
    setIsCreatingPairing(true);
    setFeedback(null);
    setCopiedLink(false);
    setCopiedCode(false);
    try {
      const session = await createDevicePairingSession({
        targetRole: roleToUse,
      });
      setPairingSession(session);
      setFeedback({
        tone: 'success',
        message: `Código ${formatSixDigitCode(session.code)} e QR Code gerados! Aponte a câmera do celular ou digite os 6 dígitos.`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Falha ao gerar código de conexão.',
      });
    } finally {
      setIsCreatingPairing(false);
    }
  };

  const handlePairWithCode = async () => {
    const clean = normalizeSixDigitCode(codeInput);
    if (clean.length !== 6) {
      setFeedback({
        tone: 'error',
        message: 'Digite os 6 dígitos do código exibido na Coordenação.',
      });
      return;
    }

    setIsPairingClient(true);
    setFeedback(null);
    try {
      const nextConfig = await pairDeviceWithSixDigitCode(
        clean,
        deviceNameInput.trim() || undefined,
      );
      setCodeInput('');
      setFeedback({
        tone: 'success',
        message: `Conectado com sucesso à ${nextConfig.schoolLabel}! Alunos, biometria 128D, presenças e lanches sincronizados com AES-256-GCM.`,
      });
      onPaired?.();
    } catch (err) {
      setFeedback({
        tone: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Código inválido ou expirado. Gere um novo código na Coordenação.',
      });
    } finally {
      setIsPairingClient(false);
    }
  };

  const handleSyncNow = async () => {
    setIsSyncingNow(true);
    setFeedback(null);
    try {
      await syncNow();
      setFeedback({
        tone: 'success',
        message:
          'Sincronização E2EE concluída (alunos, biometria 128D, presenças e lanches atualizados).',
      });
    } catch {
      setFeedback({
        tone: 'error',
        message: 'Não foi possível sincronizar agora. Verifique a internet.',
      });
    } finally {
      setIsSyncingNow(false);
    }
  };

  const handleCopyText = async (
    text: string,
    which: 'code' | 'link',
  ) => {
    try {
      await navigator.clipboard.writeText(text);
      if (which === 'code') {
        setCopiedCode(true);
        window.setTimeout(() => setCopiedCode(false), 2000);
      } else {
        setCopiedLink(true);
        window.setTimeout(() => setCopiedLink(false), 2000);
      }
    } catch {
      // Fallback silent
    }
  };

  const statusTestId =
    mode === 'host'
      ? TEST_IDS.dashboard.p2pStatus
      : TEST_IDS.configuracoes.p2pStatus;

  const isConnected = Boolean(config);

  return (
    <section className="overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-white shadow-[0_2px_0_#1C211A]">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D2DBD0] bg-[#F3F6EF] px-4 py-2.5 sm:px-6">
        <div className="flex items-center gap-2">
          <span className="nb-mono inline-flex items-center rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-extrabold tracking-wider text-[#141812] uppercase">
            01 · CONEXÃO RÁPIDA E2EE
          </span>
          <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
            QR CODE OU 6 DÍGITOS · AES-256-GCM · TEMPO REAL
          </span>
        </div>

        <span
          data-testid={statusTestId}
          aria-live="polite"
          className={`nb-mono inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-extrabold uppercase ${
            isConnected
              ? 'border-[#141812] bg-[#BCE34A] text-[#141812]'
              : 'border-[#C2CBC0] bg-[#E4E9DF] text-[#2B3328]'
          }`}
        >
          <Radio className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span>
            {isConnected
              ? syncStatus === 'offline'
                ? 'Conectado (Offline · Fila local)'
                : `Conectado E2EE${lastSyncedAt ? ` · ${formatTimeShort(lastSyncedAt)}` : ''}`
              : 'Aguardando pareamento'}
          </span>
        </span>
      </div>

      <div className="space-y-4 p-4 sm:p-6">
        <div className="flex items-start gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border-[1.5px] border-[#141812] bg-[#BCE34A] text-[#141812] shadow-[0_1px_0_#141812]">
            {mode === 'host' ? (
              <QrCode className="h-5 w-5 shrink-0" aria-hidden="true" />
            ) : (
              <Smartphone className="h-5 w-5 shrink-0" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-black tracking-tight text-[#141812] sm:text-xl">
              {mode === 'host'
                ? 'Conectar Celulares da Escola (QR Code ou 6 Dígitos)'
                : 'Conectar este Aparelho à Coordenação'}
            </h2>
            <p className="mt-0.5 text-sm text-[#525B4E]">
              {mode === 'host'
                ? 'Conecte celulares da Portaria, Refeitório e Cantina em 5 segundos. Todos os alunos, vetores faciais 128D, presenças e lanches são criptografados no aparelho (AES-256-GCM) antes de sincronizar em tempo real.'
                : 'Digite o código de 6 dígitos exibido no computador da Coordenação (ou escaneie o QR Code com a câmera do celular) para sincronizar automaticamente alunos, biometria 128D, presenças e lanches.'}
            </p>
          </div>
        </div>

        {/* HOST MODE (Coordenação PC) */}
        {mode === 'host' && (
          <div className="space-y-4">
            <div className="rounded-xl border border-[#C9D2C5] bg-[#FBFDF9] p-4">
              <p className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
                PASSO 1 · ESCOLHA O TIPO DE APARELHO QUE VAI CONECTAR
              </p>

              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                {(
                  [
                    { id: 'portaria', label: 'Celular Portaria / Refeitório' },
                    { id: 'cantina', label: 'Celular / Tablet Cantina' },
                    { id: 'coordenacao', label: 'Outro PC Coordenação' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setTargetRole(opt.id);
                      if (pairingSession) {
                        void handleGeneratePairing(opt.id);
                      }
                    }}
                    className={`min-h-[40px] rounded-lg border-[1.5px] px-3 py-1.5 text-xs font-extrabold transition-colors ${
                      targetRole === opt.id
                        ? 'border-[#141812] bg-[#BCE34A] text-[#141812] shadow-[0_1px_0_#141812]'
                        : 'border-[#C9D2C5] bg-white text-[#2B3328] hover:border-[#141812]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  data-testid={TEST_IDS.dashboard.p2pHostBtn}
                  disabled={isCreatingPairing}
                  onClick={() => {
                    void handleGeneratePairing(targetRole);
                  }}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border-[1.5px] border-[#141812] bg-[#BCE34A] px-4 py-2 text-xs font-extrabold text-[#141812] shadow-[0_1px_0_#141812] transition-colors hover:bg-[#AEE026] disabled:opacity-50"
                >
                  <QrCode className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {isCreatingPairing
                      ? 'Gerando QR Code e Código...'
                      : 'Gerar QR Code e Código de 6 Dígitos'}
                  </span>
                </button>

                {isConnected && (
                  <button
                    type="button"
                    data-testid={TEST_IDS.dashboard.p2pPushStudentsBtn}
                    disabled={isSyncingNow}
                    onClick={() => {
                      void handleSyncNow();
                    }}
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border-[1.5px] border-[#141812] bg-white px-4 py-2 text-xs font-extrabold text-[#141812] hover:bg-[#EFF7D4] disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-4 w-4 shrink-0 ${isSyncingNow ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>Sincronizar Agora (Incluindo Biometria 128D)</span>
                  </button>
                )}
              </div>
            </div>

            {/* Active Pairing QR Code + 6-Digit Code Display */}
            {pairingSession && (
              <div className="grid grid-cols-1 items-center gap-4 rounded-xl border-2 border-[#BCE34A] bg-[#EFF7D4] p-4 md:grid-cols-12">
                <div className="flex flex-col items-center justify-center md:col-span-5">
                  <QrCodeSvg
                    value={pairingSession.qrUrl}
                    size={212}
                    label="QR Code de pareamento rápido E2EE"
                  />
                  <span className="nb-mono mt-2 text-center text-[10px] font-bold text-[#141812]">
                    Aponte a câmera do celular para conectar direto em{' '}
                    {ROLE_LABELS[pairingSession.targetRole]}
                  </span>
                </div>

                <div className="space-y-3 md:col-span-7">
                  <div className="rounded-xl border-[1.5px] border-[#141812] bg-white p-4">
                    <span className="nb-mono block text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
                      OU DIGITE ESTE CÓDIGO NO CELULAR (VÁLIDO POR 10 MIN)
                    </span>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <span
                        data-testid={TEST_IDS.dashboard.p2pOfferOutput}
                        className="nb-mono text-3xl font-black tracking-[0.18em] text-[#141812] sm:text-4xl"
                      >
                        {formatSixDigitCode(pairingSession.code)}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          void handleCopyText(pairingSession.code, 'code');
                        }}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#141812] bg-[#F3F6EF] px-3 py-1.5 text-xs font-bold text-[#141812] hover:bg-[#BCE34A]"
                      >
                        {copiedCode ? (
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>{copiedCode ? 'Copiado!' : 'Copiar Código'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        void handleCopyText(pairingSession.qrUrl, 'link');
                      }}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border-[1.5px] border-[#141812] bg-white px-3 py-1.5 text-xs font-extrabold text-[#141812] hover:bg-[#F3F6EF]"
                    >
                      <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {copiedLink
                          ? 'Link Copiado (envie no WhatsApp da escola)!'
                          : 'Copiar Link Direto de Conexão'}
                      </span>
                    </button>
                  </div>

                  <p className="flex items-start gap-1.5 text-xs font-medium text-[#141812]">
                    <ShieldCheck
                      className="mt-0.5 h-4 w-4 shrink-0 text-[#141812]"
                      aria-hidden="true"
                    />
                    <span>
                      <strong>LGPD Zero-Knowledge:</strong> A chave de
                      criptografia nunca é enviada ao servidor (viaja apenas no{' '}
                      <code>#fragment</code> do QR ou protegida pelo código de 6
                      dígitos).
                    </span>
                  </p>
                </div>
              </div>
            )}

            {/* Connected School Devices Roster */}
            {isConnected && (
              <div className="rounded-xl border border-[#C9D2C5] bg-[#FBFDF9] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
                    APARELHOS CONECTADOS NA ESCOLA ({connectedDevices.length || 1})
                  </span>
                  <span className="nb-mono text-[10px] font-bold text-[#525B4E]">
                    SALA: {config?.roomId.slice(0, 10)}…
                  </span>
                </div>

                <div className="mt-2.5 divide-y divide-[#D2DBD0] rounded-lg border border-[#D2DBD0] bg-white">
                  {(connectedDevices.length > 0
                    ? connectedDevices
                    : [
                        {
                          deviceId: config!.deviceId,
                          deviceName: config!.deviceName,
                          role: config!.role,
                          updatedAt: config!.pairedAt,
                          isCurrentDevice: true,
                        },
                      ]
                  ).map((dev) => (
                    <div
                      key={dev.deviceId}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"
                    >
                      <div className="flex items-center gap-2">
                        <span className="h-2.5 w-2.5 rounded-full bg-[#BCE34A] ring-1 ring-[#141812]" />
                        <div>
                          <p className="text-xs font-extrabold text-[#141812]">
                            {dev.deviceName}{' '}
                            {dev.isCurrentDevice && (
                              <span className="nb-mono ml-1 rounded bg-[#EFF7D4] px-1.5 py-0.5 text-[10px] font-bold text-[#141812]">
                                ESTE APARELHO
                              </span>
                            )}
                          </p>
                          <p className="nb-mono text-[10px] text-[#525B4E]">
                            {ROLE_LABELS[dev.role] ?? dev.role} · Último envio:{' '}
                            {formatTimeShort(dev.updatedAt)}
                          </p>
                        </div>
                      </div>

                      {!dev.isCurrentDevice && (
                        <button
                          type="button"
                          onClick={() => {
                            void revokePeerDevice(dev.deviceId);
                          }}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-[#991B1B] bg-rose-50 px-2.5 py-1 text-[11px] font-bold text-[#7F1D1D] hover:bg-rose-100"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Remover</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* CLIENT MODE (Celular Portaria / Refeitório / Cantina) */}
        {mode === 'client' && (
          <div className="space-y-4">
            {isConnected && config ? (
              <div className="rounded-xl border-[1.5px] border-[#141812] bg-[#EFF7D4] p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <span className="nb-mono text-[10px] font-extrabold tracking-wider text-[#141812] uppercase">
                      APARELHO PAREADO · SINCRONIZAÇÃO AUTOMÁTICA ATIVA
                    </span>
                    <p className="mt-1 text-base font-black text-[#141812]">
                      {config.schoolLabel} — {config.deviceName}
                    </p>
                    <p className="nb-mono mt-0.5 text-xs font-semibold text-[#2B3328]">
                      Papel: {ROLE_LABELS[config.role] ?? config.role} ·
                      Criptografia: AES-256-GCM (E2EE)
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={isSyncingNow}
                      onClick={() => {
                        void handleSyncNow();
                      }}
                      className="inline-flex min-h-[42px] items-center gap-2 rounded-lg border-[1.5px] border-[#141812] bg-[#BCE34A] px-3.5 py-2 text-xs font-extrabold text-[#141812] shadow-[0_1px_0_#141812] hover:bg-[#AEE026] disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-4 w-4 ${isSyncingNow ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>Sincronizar Agora</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        disconnectSyncConfig();
                        setFeedback({
                          tone: 'info',
                          message: 'Aparelho desconectado da sincronização.',
                        });
                      }}
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-xs font-bold text-[#141812] hover:bg-rose-50 hover:text-[#7F1D1D]"
                    >
                      <Unlink className="h-4 w-4" aria-hidden="true" />
                      <span>Desconectar</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3 rounded-xl border border-[#C9D2C5] bg-[#FBFDF9] p-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="e2ee-six-digit-code"
                      className="nb-mono block text-[10px] font-bold tracking-wider text-[#141812] uppercase"
                    >
                      CÓDIGO DE 6 DÍGITOS DA COORDENAÇÃO
                    </label>
                    <input
                      id="e2ee-six-digit-code"
                      data-testid={TEST_IDS.configuracoes.p2pOfferInput}
                      type="text"
                      inputMode="numeric"
                      maxLength={7}
                      value={formatSixDigitCode(codeInput)}
                      onChange={(e) =>
                        setCodeInput(normalizeSixDigitCode(e.target.value))
                      }
                      placeholder="000-000"
                      className="nb-mono mt-1 min-h-[48px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-center text-2xl font-black tracking-[0.2em] text-[#141812] placeholder:text-[#9AA396] focus:border-[#141812] focus:outline-2 focus:outline-[#BCE34A]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="e2ee-device-name"
                      className="nb-mono block text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
                    >
                      NOME DESTE APARELHO (OPCIONAL)
                    </label>
                    <input
                      id="e2ee-device-name"
                      type="text"
                      value={deviceNameInput}
                      onChange={(e) => setDeviceNameInput(e.target.value)}
                      placeholder="Ex: Celular Portaria 1"
                      className="mt-1 min-h-[48px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-bold text-[#141812] focus:border-[#141812] focus:outline-2 focus:outline-[#BCE34A]"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    data-testid={TEST_IDS.configuracoes.p2pConnectBtn}
                    disabled={
                      isPairingClient ||
                      normalizeSixDigitCode(codeInput).length !== 6
                    }
                    onClick={() => {
                      void handlePairWithCode();
                    }}
                    className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-lg border-[1.5px] border-[#141812] bg-[#BCE34A] px-5 py-2.5 text-sm font-extrabold text-[#141812] shadow-[0_1px_0_#141812] transition-colors hover:bg-[#AEE026] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      {isPairingClient
                        ? 'Conectando e baixando base...'
                        : 'Conectar Aparelho (6 Dígitos)'}
                    </span>
                  </button>

                  <p className="text-xs font-medium text-[#525B4E]">
                    Dica: você também pode simplesmente apontar a câmera normal
                    do celular para o <strong>QR Code</strong> na tela da
                    Coordenação.
                  </p>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Feedback Banner */}
        {feedback && (
          <div
            role={feedback.tone === 'error' ? 'alert' : 'status'}
            className={`flex items-start gap-2 rounded-lg border-[1.5px] p-3 text-xs font-bold ${
              feedback.tone === 'success'
                ? 'border-[#141812] bg-[#EFF7D4] text-[#141812]'
                : feedback.tone === 'error'
                  ? 'border-[#991B1B] bg-[#FEE2E2] text-[#450A0A]'
                  : 'border-[#1C211A] bg-[#F3F6EF] text-[#141812]'
            }`}
          >
            {feedback.tone === 'error' ? (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>{feedback.message}</span>
          </div>
        )}
      </div>
    </section>
  );
}
