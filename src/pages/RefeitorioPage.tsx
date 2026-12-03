import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ShieldAlert,
  ShieldCheck,
  Utensils,
  X,
} from 'lucide-react';
import {
  CameraScanner,
  type CameraScannerFeedback,
  type FaceExtractedOkResult,
} from '../components/CameraScanner';
import { ManualSearchPanel } from '../components/ManualSearchPanel';
import {
  StatusBanner,
  formatTimestampPtBr,
  type StatusBannerProps,
} from '../components/StatusBanner';
import { SchoolDomainError } from '../domain/attendanceRules';
import {
  TEST_IDS,
  type FaceExtractionResult,
  type SnackLookupResult,
} from '../domain/contracts';
import { getLocalDateString } from '../domain/dateShift';
import { matchFaceDescriptor } from '../domain/faceMatching';
import {
  DEFAULT_APP_SETTINGS_VALUES,
  SHIFT_LABELS,
  SNACK_STATUS_LABELS,
  type AppSettings,
  type IdentificationMethod,
  type ShiftOperationMode,
  type Student,
} from '../domain/types';
import { schoolService } from '../services/schoolService';
import { useE2EESync } from '../services/sync/e2eeSyncClient';

interface ActiveRefeitorioSession {
  lookup: SnackLookupResult;
  method: IdentificationMethod;
}

const SHIFT_MODE_LABELS: Record<ShiftOperationMode, string> = {
  auto: 'Automático (turno do aluno)',
  manha: 'Manhã',
  tarde: 'Tarde',
  integral: 'Integral',
};

export function RefeitorioPage() {
  const shiftSelectId = useId();

  const [students, setStudents] = useState<Student[]>([]);
  const [settings, setSettings] = useState<AppSettings>(() => ({
    ...DEFAULT_APP_SETTINGS_VALUES,
    updatedAt: new Date().toISOString(),
  }));
  const [operationMode, setOperationMode] =
    useState<ShiftOperationMode>('auto');
  const [activeSession, setActiveSession] =
    useState<ActiveRefeitorioSession | null>(null);
  const [statusBanner, setStatusBanner] = useState<Omit<
    StatusBannerProps,
    'testId'
  > | null>(null);
  const [scannerFeedback, setScannerFeedback] =
    useState<CameraScannerFeedback | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const userChangedShiftRef = useRef(false);
  const submittingRef = useRef(false);
  const cooldownUntilRef = useRef(0);
  const operationModeRef = useRef<ShiftOperationMode>(operationMode);
  operationModeRef.current = operationMode;

  const loadData = useCallback(async () => {
    try {
      const [allStudents, loadedSettings] = await Promise.all([
        schoolService.listStudents(),
        schoolService.getSettings(),
      ]);
      setStudents(allStudents);
      setSettings(loadedSettings);
      if (!userChangedShiftRef.current) {
        setOperationMode(loadedSettings.defaultShiftMode);
      }
    } catch {
      // Keep current state on transient read error
    }
  }, []);

  useEffect(() => {
    void loadData();
    const unsubscribe = schoolService.subscribe?.(() => {
      void loadData();
    });
    return () => {
      unsubscribe?.();
    };
  }, [loadData]);

  const activeStudents = useMemo(
    () => students.filter((student) => student.active),
    [students],
  );

  const enrolledBiometricCount = useMemo(
    () =>
      activeStudents.filter(
        (student) =>
          Array.isArray(student.descriptors) && student.descriptors.length > 0,
      ).length,
    [activeStudents],
  );

  // Automatic Zero-Knowledge E2EE sync every 3.5 seconds
  useE2EESync({
    enabled: true,
    intervalMs: 3500,
  });

  const lookupStudentForPickup = useCallback(
    async (
      student: Student,
      method: IdentificationMethod,
      modeOverride?: ShiftOperationMode,
    ) => {
      const activeMode = modeOverride ?? operationModeRef.current;

      if (!student.active) {
        setActiveSession(null);
        setStatusBanner({
          variant: 'error',
          title: 'Aluno inativo no cadastro',
          studentName: student.name,
          studentEnrollment: student.enrollment,
          studentClass: student.className,
          message: `O aluno "${student.name}" está inativo e não pode retirar lanche.`,
        });
        return;
      }

      const today = getLocalDateString();

      try {
        const lookup = await schoolService.getSnackStatusForPickup(
          student.id,
          today,
          activeMode,
        );

        setActiveSession({ lookup, method });

        const shiftLabel = SHIFT_LABELS[lookup.effectiveShift];

        if (lookup.isBlockedAlreadyDelivered && lookup.snack) {
          const formattedDelivered = formatTimestampPtBr(
            lookup.snack.deliveredAt,
          );
          setStatusBanner({
            variant: 'error',
            title: `Bloqueado: Lanche já ${
              lookup.snack.isExceptional
                ? 'liberado excepcionalmente / retirado'
                : 'entregue / retirado'
            } (${student.name})`,
            studentName: student.name,
            studentEnrollment: student.enrollment,
            studentClass: student.className,
            shiftLabel,
            timestamp: lookup.snack.deliveredAt,
            crossShiftWarning: lookup.crossShiftWarning,
            message: `Nova retirada bloqueada neste turno. O lanche já foi ${
              lookup.snack.isExceptional
                ? 'liberado excepcionalmente'
                : 'retirado / entregue'
            }${formattedDelivered ? ` às ${formattedDelivered}` : ''}.`,
          });
        } else if (lookup.needsExceptionalRelease) {
          const reasonText =
            lookup.attendance === null
              ? 'O aluno não possui registro de entrada na Portaria neste turno.'
              : 'O aluno informou na Portaria que não iria lanchar (Não solicitado).';
          setStatusBanner({
            variant: 'warning',
            title: `Lanche não solicitado para ${student.name}`,
            studentName: student.name,
            studentEnrollment: student.enrollment,
            studentClass: student.className,
            shiftLabel,
            timestamp: lookup.attendance?.checkedInAt,
            crossShiftWarning: lookup.crossShiftWarning,
            message: `${reasonText} Caso autorizado pela equipe, utilize o botão "Liberar Excepcionalmente".`,
          });
        } else if (lookup.canDeliverNormal) {
          setStatusBanner({
            variant: 'info',
            title: `Lanche disponível para retirada (${student.name})`,
            studentName: student.name,
            studentEnrollment: student.enrollment,
            studentClass: student.className,
            shiftLabel,
            timestamp: lookup.snack?.requestedAt,
            crossShiftWarning: lookup.crossShiftWarning,
            message: `Solicitação de lanche localizada no turno ${shiftLabel}${
              lookup.resolvedFromIntegralFallback
                ? ' (via turno Integral)'
                : ''
            }. Confirme a entrega abaixo.`,
          });
        }
      } catch (err) {
        const errorMessage =
          err instanceof SchoolDomainError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'Erro ao consultar status de lanche.';
        setActiveSession(null);
        setStatusBanner({
          variant: 'error',
          title: `Falha ao consultar ${student.name}`,
          studentName: student.name,
          studentEnrollment: student.enrollment,
          studentClass: student.className,
          message: errorMessage,
        });
      }
    },
    [],
  );

  const handleShiftChange = (nextMode: ShiftOperationMode) => {
    userChangedShiftRef.current = true;
    cooldownUntilRef.current = 0;
    setOperationMode(nextMode);
    if (activeSession) {
      void lookupStudentForPickup(
        activeSession.lookup.student,
        activeSession.method,
        nextMode,
      );
    }
  };

  const handleExtractionStatus = useCallback((result: FaceExtractionResult) => {
    if (result.status === 'no_face') {
      setScannerFeedback({
        tone: 'info',
        text: 'Nenhum rosto detectado no quadro. Posicione o rosto em frente à câmera ou utilize a busca manual.',
      });
    } else if (result.status === 'multiple_faces') {
      setScannerFeedback({
        tone: 'warning',
        text: 'Múltiplos rostos detectados (mais de um rosto no quadro). Posicione apenas um rosto por vez.',
      });
    } else if (result.status === 'error') {
      setScannerFeedback({
        tone: 'error',
        text:
          result.message ??
          'Não foi possível processar o reconhecimento facial. Utilize a busca manual.',
      });
    }
  }, []);

  const handleFaceExtracted = useCallback(
    async (
      extraction: FaceExtractedOkResult,
      source: 'camera' | 'upload',
    ) => {
      if (
        source === 'camera' &&
        Date.now() < cooldownUntilRef.current
      ) {
        return;
      }

      const [latestStudents, latestSettings] = await Promise.all([
        schoolService.listStudents({ active: true }).catch(() => activeStudents),
        schoolService.getSettings().catch(() => settings),
      ]);

      const match = matchFaceDescriptor(
        extraction.descriptor,
        latestStudents,
        latestSettings.matchThreshold,
      );

      if (match.reason === 'no_enrolled_students') {
        setScannerFeedback({
          tone: 'warning',
          text: 'Nenhum aluno com biometria facial cadastrada. Cadastre na aba Alunos ou utilize a busca manual.',
        });
        return;
      }

      if (!match.matched || !match.student) {
        setScannerFeedback({
          tone: 'warning',
          text: `Rosto não reconhecido (aluno não identificado${
            match.distance !== null
              ? ` — distância ${match.distance.toFixed(2)} > limiar ${latestSettings.matchThreshold.toFixed(2)}`
              : ''
          }). Utilize a busca manual.`,
        });
        return;
      }

      cooldownUntilRef.current = Date.now() + latestSettings.scanCooldownMs;

      setScannerFeedback({
        tone: 'success',
        text: `Aluno reconhecido: ${match.student.name} (distância ${(match.distance ?? 0).toFixed(2)}).`,
      });

      await lookupStudentForPickup(
        match.student,
        'face',
        operationModeRef.current,
      );
    },
    [activeStudents, lookupStudentForPickup, settings],
  );

  const handleManualSelect = useCallback(
    async (student: Student) => {
      await lookupStudentForPickup(student, 'manual', operationModeRef.current);
    },
    [lookupStudentForPickup],
  );

  const handleConfirmPickup = async () => {
    if (!activeSession || submittingRef.current) {
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);

    const { lookup, method } = activeSession;
    const { student } = lookup;
    const today = getLocalDateString();

    try {
      const result = await schoolService.confirmSnackPickup({
        studentId: student.id,
        date: today,
        operationMode,
        method,
      });

      if (method === 'face') {
        cooldownUntilRef.current = Date.now() + settings.scanCooldownMs;
      }

      const shiftLabel = SHIFT_LABELS[result.effectiveShift];

      if (result.outcome === 'delivered') {
        const formattedTime = formatTimestampPtBr(result.deliveredAt);
        setStatusBanner({
          variant: 'success',
          title: `Retirada confirmada — Lanche entregue para ${student.name}`,
          studentName: student.name,
          studentEnrollment: student.enrollment,
          studentClass: student.className,
          shiftLabel,
          timestamp: result.deliveredAt,
          crossShiftWarning: result.crossShiftWarning,
          message: `Lanche entregue com sucesso no turno ${shiftLabel}${
             formattedTime ? ` às ${formattedTime}` : ''
          }.`,
        });
        setActiveSession(null);
      } else if (result.outcome === 'blocked_already_delivered') {
        const formattedTime = formatTimestampPtBr(result.deliveredAt);
        setStatusBanner({
          variant: 'error',
          title: `Bloqueado: Lanche já retirado / entregue (${student.name})`,
          studentName: student.name,
          studentEnrollment: student.enrollment,
          studentClass: student.className,
          shiftLabel,
          timestamp: result.deliveredAt,
          crossShiftWarning: result.crossShiftWarning,
          message: `${result.message ?? 'Lanche já retirado neste dia e turno.'}${
            formattedTime ? ` Horário da entrega: ${formattedTime}.` : ''
          }`,
        });
        setActiveSession(null);
      } else {
        setStatusBanner({
          variant: 'warning',
          title: `Lanche não solicitado na Portaria (${student.name})`,
          studentName: student.name,
          studentEnrollment: student.enrollment,
          studentClass: student.className,
          shiftLabel,
          crossShiftWarning: result.crossShiftWarning,
          message:
            result.message ??
            'O aluno não solicitou lanche na entrada. Utilize "Liberar Excepcionalmente" se necessário.',
        });
      }
    } catch (err) {
      const errorMessage =
        err instanceof SchoolDomainError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Erro ao confirmar retirada de lanche.';
      setStatusBanner({
        variant: 'error',
        title: `Erro na retirada (${student.name})`,
        studentName: student.name,
        studentEnrollment: student.enrollment,
        studentClass: student.className,
        message: errorMessage,
      });
      setActiveSession(null);
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleExceptionalRelease = async () => {
    if (!activeSession || submittingRef.current) {
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);

    const { lookup, method } = activeSession;
    const { student } = lookup;
    const today = getLocalDateString();

    try {
      const result = await schoolService.releaseExceptionalSnack({
        studentId: student.id,
        date: today,
        operationMode,
        method,
      });

      if (method === 'face') {
        cooldownUntilRef.current = Date.now() + settings.scanCooldownMs;
      }

      const shiftLabel = SHIFT_LABELS[result.effectiveShift];
      const formattedTime = formatTimestampPtBr(result.deliveredAt);

      if (result.outcome === 'exceptional_released') {
        setStatusBanner({
          variant: 'warning',
          title: `Liberação excepcional confirmada para ${student.name}`,
          studentName: student.name,
          studentEnrollment: student.enrollment,
          studentClass: student.className,
          shiftLabel,
          timestamp: result.deliveredAt,
          crossShiftWarning: result.crossShiftWarning,
          message: `Lanche liberado excepcionalmente e entregue no turno ${shiftLabel}${
            formattedTime ? ` às ${formattedTime}` : ''
          }. Novas retiradas neste turno estão bloqueadas.`,
        });
        setActiveSession(null);
      } else if (result.outcome === 'blocked_already_delivered') {
        setStatusBanner({
          variant: 'error',
          title: `Bloqueado: Lanche já entregue / liberado (${student.name})`,
          studentName: student.name,
          studentEnrollment: student.enrollment,
          studentClass: student.className,
          shiftLabel,
          timestamp: result.deliveredAt,
          crossShiftWarning: result.crossShiftWarning,
          message: `${
            result.message ??
            'Lanche já retirado ou liberado excepcionalmente neste turno.'
          }${formattedTime ? ` Horário da entrega: ${formattedTime}.` : ''}`,
        });
        setActiveSession(null);
      }
    } catch (err) {
      const errorMessage =
        err instanceof SchoolDomainError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Erro ao realizar liberação excepcional.';
      setStatusBanner({
        variant: 'error',
        title: `Não foi possível liberar excepcionalmente (${student.name})`,
        studentName: student.name,
        studentEnrollment: student.enrollment,
        studentClass: student.className,
        message: errorMessage,
      });
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div className="w-full max-w-full space-y-4">
      <header className="overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-white shadow-[0_2px_0_rgba(20,24,18,0.08)]">
        {/* Top Overview / Telemetry Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D2DBD0] bg-[#F3F6EF] px-3.5 py-2 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="nb-mono rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#141812] uppercase">
              02 · GATE · REFEITÓRIO
            </span>
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              OPERAÇÃO · BAIXA DE LANCHE
            </span>
          </div>

          <span
            className={`nb-mono inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10px] font-bold tracking-wider uppercase ${
              enrolledBiometricCount > 0
                ? 'border-[#141812] bg-[#BCE34A] text-[#141812]'
                : 'border-[#92400E] bg-[#FEF3C7] text-[#451A03]'
            }`}
          >
            {enrolledBiometricCount > 0
              ? '[PRONTO PARA LEITURA]'
              : '[CONTINGÊNCIA ATIVA]'}
          </span>
        </div>

        {/* Main Header Content */}
        <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border-[1.5px] border-[#141812] bg-[#BCE34A] text-[#141812] shadow-[0_1px_0_#141812]">
                <Utensils className="h-4 w-4" aria-hidden="true" />
              </span>
              <h2 className="truncate text-lg font-extrabold tracking-tight text-[#141812] sm:text-xl">
                Refeitório — Retirada de Lanche
              </h2>
            </div>
            <p className="mt-1 text-xs font-medium text-[#525B4E] sm:text-sm">
              Identifique o aluno para confirmar a entrega do lanche ou realizar liberação excepcional.
            </p>
          </div>

          <div className="flex w-full flex-col gap-1 sm:w-auto sm:min-w-[240px]">
            <label
              htmlFor={shiftSelectId}
              className="nb-mono text-[11px] font-bold tracking-wider text-[#525B4E] uppercase"
            >
              Modo de turno da operação
            </label>
            <select
              id={shiftSelectId}
              data-testid={TEST_IDS.refeitorio.shiftSelect}
              value={operationMode}
              onChange={(e) =>
                handleShiftChange(e.target.value as ShiftOperationMode)
              }
              className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-[#FBFDF9] px-3 py-2 text-sm font-bold text-[#141812] focus:bg-white focus:outline-2 focus:outline-offset-0 focus:outline-[#141812]"
            >
              <option value="auto">Automático (turno do aluno)</option>
              <option value="manha">Manhã</option>
              <option value="tarde">Tarde</option>
              <option value="integral">Integral</option>
            </select>
          </div>
        </div>

        {/* Telemetry Matrix Cells */}
        <div className="grid grid-cols-3 divide-x divide-[#D2DBD0] border-t border-[#D2DBD0] bg-[#F3F6EF]">
          <div className="px-3 py-2 sm:px-5">
            <p className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              ALUNOS ATIVOS
            </p>
            <p className="nb-mono mt-0.5 text-xs font-extrabold text-[#141812] sm:text-sm">
              {activeStudents.length}
            </p>
          </div>
          <div className="px-3 py-2 sm:px-5">
            <p className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              BIOMETRIA 128D
            </p>
            <p className="nb-mono mt-0.5 text-xs font-extrabold text-[#141812] sm:text-sm">
              {enrolledBiometricCount} / {activeStudents.length}
            </p>
          </div>
          <div className="px-3 py-2 sm:px-5">
            <p className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              MODO DE TURNO
            </p>
            <p className="nb-mono mt-0.5 truncate text-xs font-extrabold text-[#141812] sm:text-sm">
              {SHIFT_MODE_LABELS[operationMode]}
            </p>
          </div>
        </div>
      </header>

      {enrolledBiometricCount === 0 && (
        <div
          role="note"
          className="flex items-start gap-2.5 rounded-xl border-[1.5px] border-[#92400E] bg-[#FEF3C7] p-3.5 text-xs font-bold text-[#451A03] shadow-[0_2px_0_#92400E] sm:text-sm"
        >
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-[#92400E]"
            aria-hidden="true"
          />
          <span className="break-words">
            Nenhum aluno ativo com biometria facial cadastrada no momento. Cadastre a biometria na aba Alunos ou utilize a busca manual abaixo.
          </span>
        </div>
      )}

      {statusBanner && (
        <StatusBanner
          testId={TEST_IDS.refeitorio.statusBanner}
          {...statusBanner}
          onDismiss={() => setStatusBanner(null)}
        />
      )}

      {activeSession && (
        <section
          aria-label="Ações de retirada de lanche do aluno"
          className="w-full max-w-full rounded-xl border-2 border-[#BCE34A] bg-[#EFF7D4] p-1.5 shadow-[0_2px_0_#141812]"
        >
          <div className="rounded-lg border-[1.5px] border-[#141812] bg-white p-4 sm:p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#D2DBD0] pb-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="nb-mono rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#141812] uppercase">
                  02
                </span>
                <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
                  GATE · REFEITÓRIO · ALUNO SELECIONADO
                </span>
              </div>

              <span className="nb-mono inline-flex items-center gap-1 rounded-full border border-[#141812] bg-[#EFF7D4] px-2.5 py-0.5 text-[11px] font-bold text-[#141812]">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {activeSession.method === 'face'
                    ? 'Reconhecimento Facial'
                    : 'Seleção Manual'}
                </span>
              </span>
            </div>

            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="nb-mono inline-flex items-center rounded-full border border-[#1C211A] bg-[#F3F6EF] px-2.5 py-0.5 text-xs font-bold text-[#141812]">
                    Turno efetivo:{' '}
                    {SHIFT_LABELS[activeSession.lookup.effectiveShift]}
                  </span>
                  <span
                    className={`nb-mono inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-bold ${
                      activeSession.lookup.isBlockedAlreadyDelivered
                        ? 'border-[#991B1B] bg-[#FEE2E2] text-[#450A0A]'
                        : activeSession.lookup.canDeliverNormal
                          ? 'border-[#141812] bg-[#BCE34A] text-[#141812]'
                          : 'border-[#92400E] bg-[#FEF3C7] text-[#451A03]'
                    }`}
                  >
                    Status:{' '}
                    {activeSession.lookup.snack
                      ? SNACK_STATUS_LABELS[activeSession.lookup.snack.status]
                      : 'Não solicitado / Sem entrada'}
                  </span>
                </div>

                <h3 className="mt-2 break-words text-lg font-extrabold tracking-tight text-[#141812] sm:text-xl">
                  {activeSession.lookup.student.name}
                </h3>

                <p className="nb-mono mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-semibold text-[#525B4E] sm:text-sm">
                  <span>
                    Matrícula: {activeSession.lookup.student.enrollment}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Turma: {activeSession.lookup.student.className}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Turno cadastrado:{' '}
                    {SHIFT_LABELS[activeSession.lookup.student.shift]}
                  </span>
                </p>

                {activeSession.lookup.isBlockedAlreadyDelivered &&
                  activeSession.lookup.snack?.deliveredAt && (
                    <div className="nb-mono mt-2 inline-flex flex-wrap items-center gap-2 rounded-lg border border-[#991B1B] bg-[#FEE2E2] px-3 py-1.5 text-xs font-bold text-[#450A0A]">
                      <Ban className="h-4 w-4 shrink-0 text-[#991B1B]" aria-hidden="true" />
                      <span>
                        Já retirado às{' '}
                        {formatTimestampPtBr(
                          activeSession.lookup.snack.deliveredAt,
                        ) ?? '--:--'}
                      </span>
                    </div>
                  )}

                {activeSession.lookup.crossShiftWarning && (
                  <div className="mt-2 flex items-start gap-2 rounded-lg border border-[#92400E] bg-[#FEF3C7] px-3 py-2 text-xs font-bold text-[#451A03]">
                    <AlertTriangle
                      className="mt-0.5 h-4 w-4 shrink-0 text-[#92400E]"
                      aria-hidden="true"
                    />
                    <span className="break-words">
                      {activeSession.lookup.crossShiftWarning}
                    </span>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => setActiveSession(null)}
                aria-label="Cancelar seleção do aluno"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border-[1.5px] border-[#1C211A] bg-[#F3F6EF] px-3 py-2 text-xs font-bold text-[#141812] transition-colors hover:bg-[#E4E9DF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#141812]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 border-t border-[#D2DBD0] pt-3.5 sm:grid-cols-2">
              <button
                type="button"
                data-testid={TEST_IDS.refeitorio.confirmPickup}
                disabled={
                  isSubmitting ||
                  !activeSession.lookup.canDeliverNormal ||
                  activeSession.lookup.isBlockedAlreadyDelivered
                }
                onClick={() => {
                  void handleConfirmPickup();
                }}
                className="inline-flex min-h-[52px] w-full items-center justify-center gap-2.5 rounded-xl border-[1.5px] border-[#141812] bg-[#BCE34A] px-4 py-3 text-base font-extrabold text-[#141812] shadow-[0_1px_0_#141812] transition-colors hover:bg-[#AEE026] disabled:cursor-not-allowed disabled:border-[#C9D2C5] disabled:bg-[#E4E9DF] disabled:text-[#717A6C] disabled:shadow-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#141812]"
              >
                <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
                <span>Confirmar Retirada</span>
              </button>

              <button
                type="button"
                data-testid={TEST_IDS.refeitorio.exceptionalRelease}
                disabled={
                  isSubmitting ||
                  !activeSession.lookup.needsExceptionalRelease ||
                  activeSession.lookup.isBlockedAlreadyDelivered
                }
                onClick={() => {
                  void handleExceptionalRelease();
                }}
                className="inline-flex min-h-[52px] w-full items-center justify-center gap-2.5 rounded-xl border-[1.5px] border-[#92400E] bg-[#FDE68A] px-4 py-3 text-base font-extrabold text-[#451A03] shadow-[0_1px_0_#92400E] transition-colors hover:bg-[#FCD34D] disabled:cursor-not-allowed disabled:border-[#C9D2C5] disabled:bg-[#E4E9DF] disabled:text-[#717A6C] disabled:shadow-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#92400E]"
              >
                <ShieldAlert className="h-5 w-5 shrink-0" aria-hidden="true" />
                <span>Liberar Excepcionalmente</span>
              </button>
            </div>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <CameraScanner
          autoScan={true}
          scanIntervalMs={450}
          scanCooldownMs={settings.scanCooldownMs}
          paused={
            activeSession !== null &&
            !activeSession.lookup.isBlockedAlreadyDelivered
          }
          allowManualCapture={true}
          allowPhotoUpload={false}
          onFaceExtracted={handleFaceExtracted}
          onExtractionStatus={handleExtractionStatus}
          externalFeedback={scannerFeedback}
          captureButtonLabel="Reconhecer rosto agora"
        />

        <ManualSearchPanel
          inputTestId={TEST_IDS.refeitorio.searchInput}
          resultsTestId={TEST_IDS.refeitorio.searchResults}
          students={activeStudents}
          selectedStudentId={activeSession?.lookup.student.id ?? null}
          onSelectStudent={handleManualSelect}
          label="Busca manual por nome ou matrícula"
          placeholder="Buscar aluno por nome ou matrícula..."
          helperText="Digite o nome ou matrícula do aluno para consultar e dar baixa no lanche."
        />
      </div>
    </div>
  );
}
