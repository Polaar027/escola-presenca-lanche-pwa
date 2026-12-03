import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  ShieldCheck,
  UserCheck,
  Utensils,
  UtensilsCrossed,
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
  type KitchenRosterRow,
} from '../domain/contracts';
import { getLocalDateString, resolveEffectiveShift } from '../domain/dateShift';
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

interface SelectedPortariaCandidate {
  student: Student;
  method: IdentificationMethod;
  matchDistance?: number;
  existingRow: KitchenRosterRow | null;
}

const SHIFT_MODE_LABELS: Record<ShiftOperationMode, string> = {
  auto: 'Automático (turno do aluno)',
  manha: 'Manhã',
  tarde: 'Tarde',
  integral: 'Integral',
};

export function PortariaPage() {
  const shiftSelectId = useId();

  const [students, setStudents] = useState<Student[]>([]);
  const [settings, setSettings] = useState<AppSettings>(() => ({
    ...DEFAULT_APP_SETTINGS_VALUES,
    updatedAt: new Date().toISOString(),
  }));
  const [operationMode, setOperationMode] =
    useState<ShiftOperationMode>('auto');
  const [selectedCandidate, setSelectedCandidate] =
    useState<SelectedPortariaCandidate | null>(null);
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

  const inspectAndSelectStudent = useCallback(
    async (
      student: Student,
      method: IdentificationMethod,
      modeOverride?: ShiftOperationMode,
      matchDistance?: number,
    ) => {
      const activeMode = modeOverride ?? operationModeRef.current;

      if (!student.active) {
        setSelectedCandidate(null);
        setStatusBanner({
          variant: 'error',
          title: 'Aluno inativo no cadastro',
          studentName: student.name,
          studentEnrollment: student.enrollment,
          studentClass: student.className,
          message: `O aluno "${student.name}" está inativo e não pode registrar presença na Portaria.`,
        });
        return;
      }

      const today = getLocalDateString();
      const resolution = resolveEffectiveShift(student.shift, activeMode);

      let existingRow: KitchenRosterRow | null = null;
      try {
        const dashboard = await schoolService.getKitchenDashboard(
          today,
          resolution.effectiveShift,
        );
        existingRow =
          dashboard.rows.find(
            (row) =>
              row.studentId === student.id &&
              row.effectiveShift === resolution.effectiveShift,
          ) ?? null;
      } catch {
        existingRow = null;
      }

      setSelectedCandidate({
        student,
        method,
        ...(matchDistance !== undefined ? { matchDistance } : {}),
        existingRow,
      });

      if (existingRow?.present) {
        const isTerminalSnack =
          existingRow.snackStatus === 'delivered' ||
          existingRow.snackStatus === 'exceptional';
        const checkedTime = formatTimestampPtBr(existingRow.checkedInAt);
        const deliveredTime = formatTimestampPtBr(existingRow.deliveredAt);

        setStatusBanner({
          variant: 'warning',
          title: isTerminalSnack
            ? `Presença já registrada e lanche já entregue (${student.name})`
            : `Presença já registrada hoje neste turno (${student.name})`,
          studentName: student.name,
          studentEnrollment: student.enrollment,
          studentClass: student.className,
          shiftLabel: SHIFT_LABELS[resolution.effectiveShift],
          timestamp: existingRow.checkedInAt,
          ...(existingRow.deliveredAt
            ? {
                secondaryTimestampLabel: 'Entrega no refeitório',
                secondaryTimestamp: existingRow.deliveredAt,
              }
            : {}),
          crossShiftWarning: resolution.crossShiftWarning,
          message: isTerminalSnack
            ? `Entrada registrada${checkedTime ? ` às ${checkedTime}` : ''}. O lanche já foi ${
                existingRow.snackStatus === 'exceptional'
                  ? 'liberado excepcionalmente / entregue'
                  : 'entregue / retirado'
              }${deliveredTime ? ` às ${deliveredTime}` : ''} e não pode ser alterado.`
            : `Entrada já registrada${checkedTime ? ` às ${checkedTime}` : ''}. Intenção atual: ${
                SNACK_STATUS_LABELS[existingRow.snackStatus]
              }. Você pode atualizar a opção de lanche abaixo caso ainda não tenha sido retirado.`,
        });
      } else if (
        existingRow &&
        (existingRow.snackStatus === 'delivered' ||
          existingRow.snackStatus === 'exceptional')
      ) {
        setStatusBanner({
          variant: 'warning',
          title: `Atenção: Lanche já ${
            existingRow.snackStatus === 'exceptional'
              ? 'liberado excepcionalmente'
              : 'entregue'
          } (${student.name})`,
          studentName: student.name,
          studentEnrollment: student.enrollment,
          studentClass: student.className,
          shiftLabel: SHIFT_LABELS[resolution.effectiveShift],
          timestamp: existingRow.deliveredAt,
          crossShiftWarning: resolution.crossShiftWarning,
          message:
            'Confirme a entrada abaixo para registrar a presença. O status de lanche excepcional/entregue será preservado.',
        });
      }
    },
    [],
  );

  const handleShiftChange = (nextMode: ShiftOperationMode) => {
    userChangedShiftRef.current = true;
    cooldownUntilRef.current = 0;
    setOperationMode(nextMode);
    if (selectedCandidate) {
      void inspectAndSelectStudent(
        selectedCandidate.student,
        selectedCandidate.method,
        nextMode,
        selectedCandidate.matchDistance,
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

      await inspectAndSelectStudent(
        match.student,
        'face',
        operationModeRef.current,
        match.distance ?? undefined,
      );
    },
    [activeStudents, inspectAndSelectStudent, settings],
  );

  const handleManualSelect = useCallback(
    async (student: Student) => {
      await inspectAndSelectStudent(student, 'manual', operationModeRef.current);
    },
    [inspectAndSelectStudent],
  );

  const handleConfirmSnack = async (wantsSnack: boolean) => {
    if (!selectedCandidate || submittingRef.current) {
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);

    const { student, method, matchDistance } = selectedCandidate;
    const today = getLocalDateString();

    try {
      const result = await schoolService.registerPortariaEntry({
        studentId: student.id,
        date: today,
        operationMode,
        wantsSnack,
        method,
        ...(method === 'face' && matchDistance !== undefined
          ? { matchDistance }
          : {}),
        allowSnackUpdate: true,
      });

      if (method === 'face') {
        cooldownUntilRef.current = Date.now() + settings.scanCooldownMs;
      }

      const shiftLabel = SHIFT_LABELS[result.effectiveShift];

      if (result.outcome === 'checked_in') {
        if (result.alreadyDeliveredSnack) {
          setStatusBanner({
            variant: 'warning',
            title: `Presença registrada para ${student.name}`,
            studentName: student.name,
            studentEnrollment: student.enrollment,
            studentClass: student.className,
            shiftLabel,
            timestamp: result.attendance.checkedInAt,
            secondaryTimestampLabel: 'Entrega anterior',
            secondaryTimestamp: result.snack.deliveredAt,
            crossShiftWarning: result.crossShiftWarning,
            message: `Entrada confirmada no turno ${shiftLabel}. O lanche já constava como ${
              result.snack.status === 'exceptional'
                ? 'liberado excepcionalmente'
                : 'entregue / retirado'
            } e foi preservado.`,
          });
        } else {
          setStatusBanner({
            variant: 'success',
            title: wantsSnack
              ? `Presença e lanche confirmados para ${student.name}`
              : `Presença registrada para ${student.name} (sem lanche)`,
            studentName: student.name,
            studentEnrollment: student.enrollment,
            studentClass: student.className,
            shiftLabel,
            timestamp: result.attendance.checkedInAt,
            crossShiftWarning: result.crossShiftWarning,
            message: wantsSnack
              ? `Aluno registrado como presente no turno ${shiftLabel} com solicitação de lanche enviada para a Cozinha.`
              : `Aluno registrado como presente no turno ${shiftLabel} (opção: Não vai lanchar).`,
          });
        }
      } else if (result.outcome === 'already_checked_in_snack_updated') {
        setStatusBanner({
          variant: 'success',
          title: `Intenção de lanche atualizada para ${student.name}`,
          studentName: student.name,
          studentEnrollment: student.enrollment,
          studentClass: student.className,
          shiftLabel,
          timestamp: result.attendance.checkedInAt,
          crossShiftWarning: result.crossShiftWarning,
          message: `Presença já registrada hoje neste turno. Status do lanche atualizado para: ${
            SNACK_STATUS_LABELS[result.snack.status]
          }.`,
        });
      } else if (result.outcome === 'already_checked_in_snack_delivered') {
        setStatusBanner({
          variant: 'warning',
          title: `Alteração bloqueada — Lanche já entregue (${student.name})`,
          studentName: student.name,
          studentEnrollment: student.enrollment,
          studentClass: student.className,
          shiftLabel,
          timestamp: result.attendance.checkedInAt,
          secondaryTimestampLabel: 'Entrega no refeitório',
          secondaryTimestamp: result.snack.deliveredAt,
          crossShiftWarning: result.crossShiftWarning,
          message: `Presença já registrada e o lanche já foi ${
            result.snack.status === 'exceptional'
              ? 'liberado excepcionalmente / retirado'
              : 'entregue / retirado'
          }. Não é possível modificar a intenção de lanche.`,
        });
      } else {
        setStatusBanner({
          variant: 'warning',
          title: `Presença já registrada hoje para ${student.name}`,
          studentName: student.name,
          studentEnrollment: student.enrollment,
          studentClass: student.className,
          shiftLabel,
          timestamp: result.attendance.checkedInAt,
          crossShiftWarning: result.crossShiftWarning,
          message: `O aluno já fez check-in neste turno. Status atual do lanche: ${
            SNACK_STATUS_LABELS[result.snack.status]
          }.`,
        });
      }

      setSelectedCandidate(null);
    } catch (err) {
      const errorMessage =
        err instanceof SchoolDomainError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Erro ao registrar entrada na Portaria.';
      setStatusBanner({
        variant: 'error',
        title: `Não foi possível registrar ${student.name}`,
        studentName: student.name,
        studentEnrollment: student.enrollment,
        studentClass: student.className,
        message: errorMessage,
      });
      setSelectedCandidate(null);
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const activeResolution = useMemo(() => {
    if (!selectedCandidate) {
      return null;
    }
    return resolveEffectiveShift(
      selectedCandidate.student.shift,
      operationMode,
    );
  }, [selectedCandidate, operationMode]);

  const isSnackLockedOnSelected = useMemo(() => {
    const row = selectedCandidate?.existingRow;
    if (!row || !row.present) {
      return false;
    }
    return row.snackStatus === 'delivered' || row.snackStatus === 'exceptional';
  }, [selectedCandidate]);

  return (
    <div className="w-full max-w-full space-y-4">
      <header className="overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-white shadow-[0_2px_0_rgba(20,24,18,0.08)]">
        {/* Top Overview / Telemetry Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D2DBD0] bg-[#F3F6EF] px-3.5 py-2 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="nb-mono rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#141812] uppercase">
              01 · GATE · PORTARIA
            </span>
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              OPERAÇÃO · ENTRADA DIÁRIA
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
                <UserCheck className="h-4 w-4" aria-hidden="true" />
              </span>
              <h2 className="truncate text-lg font-extrabold tracking-tight text-[#141812] sm:text-xl">
                Portaria — Registro de Entrada e Lanche
              </h2>
            </div>
            <p className="mt-1 text-xs font-medium text-[#525B4E] sm:text-sm">
              Identifique o aluno por câmera ou busca manual e confirme se vai lanchar hoje.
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
              data-testid={TEST_IDS.portaria.shiftSelect}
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
          testId={TEST_IDS.portaria.statusBanner}
          {...statusBanner}
          onDismiss={() => setStatusBanner(null)}
        />
      )}

      {selectedCandidate && activeResolution && (
        <section
          aria-label="Confirmação de presença e intenção de lanche"
          className="w-full max-w-full rounded-xl border-2 border-[#BCE34A] bg-[#EFF7D4] p-1.5 shadow-[0_2px_0_#141812]"
        >
          <div className="rounded-lg border-[1.5px] border-[#141812] bg-white p-4 sm:p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#D2DBD0] pb-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="nb-mono rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#141812] uppercase">
                  01
                </span>
                <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
                  GATE · PORTARIA · ALUNO SELECIONADO
                </span>
              </div>

              <span className="nb-mono inline-flex items-center gap-1 rounded-full border border-[#141812] bg-[#EFF7D4] px-2.5 py-0.5 text-[11px] font-bold text-[#141812]">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {selectedCandidate.method === 'face'
                    ? 'Reconhecimento Facial'
                    : 'Seleção Manual'}
                </span>
              </span>
            </div>

            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="nb-mono inline-flex items-center rounded-full border border-[#1C211A] bg-[#F3F6EF] px-2.5 py-0.5 text-xs font-bold text-[#141812]">
                    Turno efetivo: {SHIFT_LABELS[activeResolution.effectiveShift]}
                  </span>
                </div>

                <h3 className="mt-2 break-words text-lg font-extrabold tracking-tight text-[#141812] sm:text-xl">
                  {selectedCandidate.student.name}
                </h3>

                <p className="nb-mono mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-semibold text-[#525B4E] sm:text-sm">
                  <span>Matrícula: {selectedCandidate.student.enrollment}</span>
                  <span aria-hidden="true">·</span>
                  <span>Turma: {selectedCandidate.student.className}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Turno cadastrado: {SHIFT_LABELS[selectedCandidate.student.shift]}
                  </span>
                </p>

                {selectedCandidate.existingRow?.present && (
                  <div className="nb-mono mt-2 inline-flex flex-wrap items-center gap-2 rounded-lg border border-[#92400E] bg-[#FEF3C7] px-3 py-1.5 text-xs font-bold text-[#451A03]">
                    <Clock className="h-3.5 w-3.5 shrink-0 text-[#92400E]" aria-hidden="true" />
                    <span>
                      Entrada já registrada às{' '}
                      {formatTimestampPtBr(selectedCandidate.existingRow.checkedInAt) ??
                        '--:--'}{' '}
                      • Lanche:{' '}
                      {SNACK_STATUS_LABELS[selectedCandidate.existingRow.snackStatus]}
                    </span>
                  </div>
                )}

                {activeResolution.crossShiftWarning && (
                  <div className="mt-2 flex items-start gap-2 rounded-lg border border-[#92400E] bg-[#FEF3C7] px-3 py-2 text-xs font-bold text-[#451A03]">
                    <AlertTriangle
                      className="mt-0.5 h-4 w-4 shrink-0 text-[#92400E]"
                      aria-hidden="true"
                    />
                    <span className="break-words">
                      {activeResolution.crossShiftWarning}
                    </span>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => setSelectedCandidate(null)}
                aria-label="Cancelar seleção do aluno"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border-[1.5px] border-[#1C211A] bg-[#F3F6EF] px-3 py-2 text-xs font-bold text-[#141812] transition-colors hover:bg-[#E4E9DF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#141812]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-4 border-t border-[#D2DBD0] pt-3.5">
              <p className="mb-2.5 text-sm font-extrabold tracking-tight text-[#141812]">
                {selectedCandidate.existingRow?.present
                  ? isSnackLockedOnSelected
                    ? 'Lanche já entregue/liberado neste turno (alteração bloqueada):'
                    : 'Atualizar intenção de lanche para hoje:'
                  : 'O aluno vai lanchar hoje na escola?'}
              </p>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  data-testid={TEST_IDS.portaria.snackYes}
                  disabled={isSubmitting || isSnackLockedOnSelected}
                  onClick={() => {
                    void handleConfirmSnack(true);
                  }}
                  className="inline-flex min-h-[52px] w-full items-center justify-center gap-2.5 rounded-xl border-[1.5px] border-[#141812] bg-[#BCE34A] px-4 py-3 text-base font-extrabold text-[#141812] shadow-[0_1px_0_#141812] transition-colors hover:bg-[#AEE026] disabled:cursor-not-allowed disabled:border-[#C9D2C5] disabled:bg-[#E4E9DF] disabled:text-[#717A6C] disabled:shadow-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#141812]"
                >
                  <Utensils className="h-5 w-5 shrink-0" aria-hidden="true" />
                  <span>Sim, vai lanchar</span>
                  <Check className="h-5 w-5 shrink-0" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  data-testid={TEST_IDS.portaria.snackNo}
                  disabled={isSubmitting || isSnackLockedOnSelected}
                  onClick={() => {
                    void handleConfirmSnack(false);
                  }}
                  className="inline-flex min-h-[52px] w-full items-center justify-center gap-2.5 rounded-xl border-[1.5px] border-[#141812] bg-[#141812] px-4 py-3 text-base font-extrabold text-white shadow-[0_1px_0_#141812] transition-colors hover:bg-[#2B3328] disabled:cursor-not-allowed disabled:border-[#C9D2C5] disabled:bg-[#E4E9DF] disabled:text-[#717A6C] disabled:shadow-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#141812]"
                >
                  <UtensilsCrossed className="h-5 w-5 shrink-0" aria-hidden="true" />
                  <span>Não vai lanchar</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <CameraScanner
          autoScan={true}
          scanIntervalMs={450}
          scanCooldownMs={settings.scanCooldownMs}
          paused={selectedCandidate !== null && !selectedCandidate.existingRow?.present}
          allowManualCapture={true}
          allowPhotoUpload={false}
          onFaceExtracted={handleFaceExtracted}
          onExtractionStatus={handleExtractionStatus}
          externalFeedback={scannerFeedback}
          captureButtonLabel="Reconhecer rosto agora"
        />

        <ManualSearchPanel
          inputTestId={TEST_IDS.portaria.searchInput}
          resultsTestId={TEST_IDS.portaria.searchResults}
          students={activeStudents}
          selectedStudentId={selectedCandidate?.student.id ?? null}
          onSelectStudent={handleManualSelect}
          label="Busca manual por nome ou matrícula"
          placeholder="Buscar aluno por nome ou matrícula..."
          helperText="Digite o nome ou matrícula do aluno para registrar entrada manualmente."
        />
      </div>
    </div>
  );
}
