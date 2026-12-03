import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  X,
} from 'lucide-react';
import type { ISOTimestamp } from '../domain/types';

export type StatusBannerVariant = 'success' | 'warning' | 'error' | 'info';

export interface StatusBannerProps {
  testId: string;
  variant: StatusBannerVariant;
  title: string;
  message?: string;
  studentName?: string;
  studentEnrollment?: string;
  studentClass?: string;
  shiftLabel?: string;
  timestamp?: ISOTimestamp;
  secondaryTimestampLabel?: string;
  secondaryTimestamp?: ISOTimestamp;
  crossShiftWarning?: string;
  onDismiss?: () => void;
  className?: string;
}

export function formatTimestampPtBr(iso?: ISOTimestamp): string | null {
  if (!iso) {
    return null;
  }
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(parsed);
  } catch {
    const hours = String(parsed.getHours()).padStart(2, '0');
    const minutes = String(parsed.getMinutes()).padStart(2, '0');
    const seconds = String(parsed.getSeconds()).padStart(2, '0');
    return `${hours}:${minutes}:${seconds}`;
  }
}

function getVariantStyles(variant: StatusBannerVariant): {
  container: string;
  iconColor: string;
  badgeBg: string;
  tagLabel: string;
} {
  switch (variant) {
    case 'success':
      return {
        container:
          'border-[1.5px] border-[#141812] bg-[#EFF7D4] text-[#141812] shadow-[0_2px_0_#141812]',
        iconColor: 'text-[#141812]',
        badgeBg: 'border-[#141812] bg-[#BCE34A] text-[#141812]',
        tagLabel: 'CONFIRMADO',
      };
    case 'warning':
      return {
        container:
          'border-[1.5px] border-[#92400E] bg-[#FEF3C7] text-[#451A03] shadow-[0_2px_0_#92400E]',
        iconColor: 'text-[#92400E]',
        badgeBg: 'border-[#92400E] bg-[#FDE68A] text-[#451A03]',
        tagLabel: 'ATENÇÃO',
      };
    case 'error':
      return {
        container:
          'border-[1.5px] border-[#991B1B] bg-[#FEE2E2] text-[#450A0A] shadow-[0_2px_0_#991B1B]',
        iconColor: 'text-[#991B1B]',
        badgeBg: 'border-[#991B1B] bg-[#FECACA] text-[#450A0A]',
        tagLabel: 'BLOQUEADO',
      };
    case 'info':
    default:
      return {
        container:
          'border-[1.5px] border-[#1C211A] bg-white text-[#141812] shadow-[0_2px_0_#1C211A]',
        iconColor: 'text-[#141812]',
        badgeBg: 'border-[#141812] bg-[#E4E9DF] text-[#141812]',
        tagLabel: 'STATUS',
      };
  }
}

export function StatusBanner({
  testId,
  variant,
  title,
  message,
  studentName,
  studentEnrollment,
  studentClass,
  shiftLabel,
  timestamp,
  secondaryTimestampLabel,
  secondaryTimestamp,
  crossShiftWarning,
  onDismiss,
  className = '',
}: StatusBannerProps) {
  const styles = getVariantStyles(variant);
  const formattedTime = formatTimestampPtBr(timestamp);
  const formattedSecondaryTime = formatTimestampPtBr(secondaryTimestamp);

  const Icon =
    variant === 'success'
      ? CheckCircle2
      : variant === 'warning'
        ? AlertTriangle
        : variant === 'error'
          ? AlertCircle
          : Info;

  return (
    <div
      data-testid={testId}
      role="status"
      aria-live="polite"
      className={`w-full max-w-full rounded-xl p-4 transition-all ${styles.container} ${className}`.trim()}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <Icon
            className={`mt-0.5 h-5 w-5 shrink-0 ${styles.iconColor}`}
            aria-hidden="true"
          />

          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`nb-mono inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold tracking-wider uppercase ${styles.badgeBg}`}
              >
                {styles.tagLabel}
              </span>
              <p className="break-words text-base font-extrabold tracking-tight leading-snug">
                {title}
              </p>
            </div>

            {studentName && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-bold">
                <span className="break-words">{studentName}</span>
                {studentEnrollment && (
                  <span className="nb-mono text-xs font-semibold opacity-85">
                    Matrícula: {studentEnrollment}
                  </span>
                )}
                {studentClass && (
                  <span className="nb-mono text-xs font-semibold opacity-85">
                    Turma: {studentClass}
                  </span>
                )}
                {shiftLabel && (
                  <span
                    className={`nb-mono inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${styles.badgeBg}`}
                  >
                    Turno: {shiftLabel}
                  </span>
                )}
              </div>
            )}

            {message && (
              <p className="break-words text-sm font-medium leading-relaxed opacity-95">
                {message}
              </p>
            )}

            {(formattedTime || formattedSecondaryTime) && (
              <div className="nb-mono flex flex-wrap items-center gap-3 pt-0.5 text-xs font-bold">
                {formattedTime && (
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Horário: {formattedTime}</span>
                  </span>
                )}
                {formattedSecondaryTime && (
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      {secondaryTimestampLabel ?? 'Registro'}:{' '}
                      {formattedSecondaryTime}
                    </span>
                  </span>
                )}
              </div>
            )}

            {crossShiftWarning && (
              <div className="mt-2 flex items-start gap-2 rounded-lg border border-[#92400E] bg-[#FEF3C7] px-3 py-2 text-xs font-bold text-[#451A03]">
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0 text-[#92400E]"
                  aria-hidden="true"
                />
                <span className="break-words">{crossShiftWarning}</span>
              </div>
            )}
          </div>
        </div>

        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Fechar aviso"
            className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg border border-transparent p-2 opacity-80 transition-opacity hover:border-current hover:bg-black/5 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#141812]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
