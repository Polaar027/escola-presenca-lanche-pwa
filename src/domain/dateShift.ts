import {
  SHIFT_LABELS,
  type LocalDateString,
  type Shift,
  type ShiftOperationMode,
} from './types';

export interface ShiftResolution {
  effectiveShift: Shift;
  crossShiftWarning?: string;
  isIntegralFlex: boolean;
}

export function getLocalDateString(date: Date = new Date()): LocalDateString {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new RangeError('Data inválida fornecida para getLocalDateString.');
  }
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const ZERO_WIDTH_CHARS_RE = /[\u200B-\u200D\u2060\uFEFF]/g;

export function normalizeText(str: string): string {
  return str
    .replace(ZERO_WIDTH_CHARS_RE, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

export function normalizeEnrollment(str: string): string {
  return str
    .replace(ZERO_WIDTH_CHARS_RE, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function resolveEffectiveShift(
  studentShift: Shift,
  operationMode: ShiftOperationMode,
): ShiftResolution {
  if (operationMode === 'auto') {
    return {
      effectiveShift: studentShift,
      isIntegralFlex: false,
    };
  }

  if (studentShift === operationMode) {
    return {
      effectiveShift: operationMode,
      isIntegralFlex: false,
    };
  }

  if (studentShift === 'integral') {
    return {
      effectiveShift: operationMode,
      isIntegralFlex: true,
    };
  }

  return {
    effectiveShift: operationMode,
    crossShiftWarning: `Aluno cadastrado no turno ${SHIFT_LABELS[studentShift]}, mas a operação está no turno ${SHIFT_LABELS[operationMode]}.`,
    isIntegralFlex: false,
  };
}
