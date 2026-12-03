import type {
  CreateStudentInput,
  PortariaEntryResult,
  UpdateStudentPatch,
} from './contracts';
import {
  normalizeEnrollment,
  normalizeText,
  resolveEffectiveShift,
} from './dateShift';
import type {
  AttendanceRecord,
  ISOTimestamp,
  IdentificationMethod,
  LocalDateString,
  Shift,
  ShiftFilter,
  ShiftOperationMode,
  SnackRecord,
  Student,
} from './types';

export const EXPECTED_DESCRIPTOR_LENGTH = 128;

export type SchoolErrorCode =
  | 'VALIDATION_ERROR'
  | 'DUPLICATE_ENROLLMENT'
  | 'STUDENT_NOT_FOUND'
  | 'STUDENT_INACTIVE'
  | 'SNACK_ALREADY_REQUESTED';

export class SchoolDomainError extends Error {
  readonly code: SchoolErrorCode;

  constructor(code: SchoolErrorCode, message: string) {
    super(message);
    this.name = 'SchoolDomainError';
    this.code = code;
  }
}

const LOCAL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function assertValidLocalDate(date: unknown): LocalDateString {
  if (typeof date !== 'string' || !LOCAL_DATE_RE.test(date)) {
    throw new SchoolDomainError(
      'VALIDATION_ERROR',
      'Data operacional inválida. Esperado formato YYYY-MM-DD.',
    );
  }
  const [yearStr, monthStr, dayStr] = date.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const parsed = new Date(year, month - 1, day);
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    throw new SchoolDomainError(
      'VALIDATION_ERROR',
      `Data operacional inexistente no calendário: ${date}.`,
    );
  }
  return date;
}

export function assertValidShift(shift: unknown): Shift {
  if (shift !== 'manha' && shift !== 'tarde' && shift !== 'integral') {
    throw new SchoolDomainError(
      'VALIDATION_ERROR',
      'Turno inválido. Valores permitidos: manha, tarde, integral.',
    );
  }
  return shift;
}

export function assertValidShiftFilter(shiftFilter: unknown): ShiftFilter {
  if (
    shiftFilter !== 'todos' &&
    shiftFilter !== 'manha' &&
    shiftFilter !== 'tarde' &&
    shiftFilter !== 'integral'
  ) {
    throw new SchoolDomainError(
      'VALIDATION_ERROR',
      'Filtro de turno inválido. Valores permitidos: todos, manha, tarde, integral.',
    );
  }
  return shiftFilter;
}

export function assertValidOperationMode(mode: unknown): ShiftOperationMode {
  if (
    mode !== 'auto' &&
    mode !== 'manha' &&
    mode !== 'tarde' &&
    mode !== 'integral'
  ) {
    throw new SchoolDomainError(
      'VALIDATION_ERROR',
      'Modo de turno inválido. Valores permitidos: auto, manha, tarde, integral.',
    );
  }
  return mode;
}

export function assertValidMethod(method: unknown): IdentificationMethod {
  if (method !== 'face' && method !== 'manual') {
    throw new SchoolDomainError(
      'VALIDATION_ERROR',
      'Método de identificação inválido. Valores permitidos: face, manual.',
    );
  }
  return method;
}

export function assertValidDescriptors(descriptors: unknown): number[][] {
  if (descriptors === undefined) {
    return [];
  }
  if (!Array.isArray(descriptors)) {
    throw new SchoolDomainError(
      'VALIDATION_ERROR',
      'Descritores biométricos devem ser uma lista de vetores.',
    );
  }

  return descriptors.map((item, idx) => {
    const isArrayLike =
      Array.isArray(item) ||
      (ArrayBuffer.isView(item) && !(item instanceof DataView));
    if (!isArrayLike) {
      throw new SchoolDomainError(
        'VALIDATION_ERROR',
        `Descritor biométrico #${idx + 1} deve ser um array numérico.`,
      );
    }
    const arr = Array.from(item as ArrayLike<number>);
    if (arr.length !== EXPECTED_DESCRIPTOR_LENGTH) {
      throw new SchoolDomainError(
        'VALIDATION_ERROR',
        `Descritor biométrico #${idx + 1} deve possuir exatamente ${EXPECTED_DESCRIPTOR_LENGTH} dimensões.`,
      );
    }
    for (let i = 0; i < arr.length; i += 1) {
      const value = arr[i];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new SchoolDomainError(
          'VALIDATION_ERROR',
          `Descritor biométrico #${idx + 1} contém valor não finito na posição ${i}.`,
        );
      }
    }
    return arr;
  });
}

function validateStudentName(name: unknown): {
  name: string;
  nameNormalized: string;
} {
  if (typeof name !== 'string') {
    throw new SchoolDomainError(
      'VALIDATION_ERROR',
      'Nome do aluno é obrigatório.',
    );
  }
  const trimmed = name.trim();
  const normalized = normalizeText(trimmed);
  if (!trimmed || !normalized) {
    throw new SchoolDomainError(
      'VALIDATION_ERROR',
      'Nome do aluno não pode ficar em branco.',
    );
  }
  return { name: trimmed, nameNormalized: normalized };
}

function validateStudentEnrollment(enrollment: unknown): {
  enrollment: string;
  enrollmentNormalized: string;
} {
  if (typeof enrollment !== 'string') {
    throw new SchoolDomainError(
      'VALIDATION_ERROR',
      'Matrícula do aluno é obrigatória.',
    );
  }
  const trimmed = enrollment.trim();
  const normalized = normalizeEnrollment(trimmed);
  if (!trimmed || !normalized) {
    throw new SchoolDomainError(
      'VALIDATION_ERROR',
      'Matrícula do aluno não pode ficar em branco.',
    );
  }
  return { enrollment: trimmed, enrollmentNormalized: normalized };
}

function validateClassName(className: unknown): string {
  if (typeof className !== 'string') {
    throw new SchoolDomainError(
      'VALIDATION_ERROR',
      'Turma do aluno deve ser um texto válido.',
    );
  }
  return className.trim();
}

function normalizePhotoDataUrl(photoDataUrl: unknown): string | undefined {
  if (photoDataUrl === undefined) {
    return undefined;
  }
  if (typeof photoDataUrl !== 'string') {
    throw new SchoolDomainError(
      'VALIDATION_ERROR',
      'Foto do aluno deve ser uma string data URL válida.',
    );
  }
  const trimmed = photoDataUrl.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function validateAndBuildStudent(
  input: CreateStudentInput,
  id: string,
  now: ISOTimestamp,
): Student {
  const { name, nameNormalized } = validateStudentName(input.name);
  const { enrollment, enrollmentNormalized } = validateStudentEnrollment(
    input.enrollment,
  );
  const className = validateClassName(input.className);
  const shift = assertValidShift(input.shift);
  const descriptors = assertValidDescriptors(input.descriptors);
  const photoDataUrl = normalizePhotoDataUrl(input.photoDataUrl);
  const active = input.active ?? true;
  if (typeof active !== 'boolean') {
    throw new SchoolDomainError(
      'VALIDATION_ERROR',
      'Status ativo do aluno deve ser booleano.',
    );
  }

  const student: Student = {
    id,
    name,
    nameNormalized,
    enrollment,
    enrollmentNormalized,
    className,
    shift,
    descriptors,
    active,
    createdAt: now,
    updatedAt: now,
  };

  if (photoDataUrl !== undefined) {
    student.photoDataUrl = photoDataUrl;
  }

  return student;
}

export function validateAndApplyStudentPatch(
  existing: Student,
  patch: UpdateStudentPatch,
  now: ISOTimestamp,
): Student {
  const nameFields =
    patch.name !== undefined
      ? validateStudentName(patch.name)
      : { name: existing.name, nameNormalized: existing.nameNormalized };

  const enrollmentFields =
    patch.enrollment !== undefined
      ? validateStudentEnrollment(patch.enrollment)
      : {
          enrollment: existing.enrollment,
          enrollmentNormalized: existing.enrollmentNormalized,
        };

  const className =
    patch.className !== undefined
      ? validateClassName(patch.className)
      : existing.className;

  const shift =
    patch.shift !== undefined ? assertValidShift(patch.shift) : existing.shift;

  const descriptors =
    patch.descriptors !== undefined
      ? assertValidDescriptors(patch.descriptors)
      : existing.descriptors.map((d) => Array.from(d));

  const active =
    patch.active !== undefined
      ? (() => {
          if (typeof patch.active !== 'boolean') {
            throw new SchoolDomainError(
              'VALIDATION_ERROR',
              'Status ativo do aluno deve ser booleano.',
            );
          }
          return patch.active;
        })()
      : existing.active;

  const photoDataUrl =
    patch.photoDataUrl !== undefined
      ? normalizePhotoDataUrl(patch.photoDataUrl)
      : existing.photoDataUrl;

  const updated: Student = {
    id: existing.id,
    name: nameFields.name,
    nameNormalized: nameFields.nameNormalized,
    enrollment: enrollmentFields.enrollment,
    enrollmentNormalized: enrollmentFields.enrollmentNormalized,
    className,
    shift,
    descriptors,
    active,
    createdAt: existing.createdAt,
    updatedAt: now,
  };

  if (photoDataUrl !== undefined) {
    updated.photoDataUrl = photoDataUrl;
  }

  return updated;
}

export function assertUniqueEnrollment(
  enrollmentNormalized: string,
  existingMatch: Student | null | undefined,
  excludeStudentId?: string,
): void {
  if (existingMatch && existingMatch.id !== excludeStudentId) {
    throw new SchoolDomainError(
      'DUPLICATE_ENROLLMENT',
      `Já existe um aluno cadastrado com a matrícula "${enrollmentNormalized}".`,
    );
  }
}

export interface EvaluatePortariaEntryParams {
  student: Student;
  date: LocalDateString;
  operationMode: ShiftOperationMode;
  wantsSnack: boolean;
  method: IdentificationMethod;
  matchDistance?: number;
  allowSnackUpdate?: boolean;
  existingAttendance: AttendanceRecord | null;
  existingSnack: SnackRecord | null;
  now: ISOTimestamp;
  newAttendanceId: string;
  newSnackId: string;
}

export interface EvaluatePortariaEntryOutput {
  result: PortariaEntryResult;
  persistAttendance: boolean;
  persistSnack: boolean;
}

function buildNewSnackRecord(params: {
  id: string;
  student: Student;
  date: LocalDateString;
  effectiveShift: Shift;
  wantsSnack: boolean;
  now: ISOTimestamp;
}): SnackRecord {
  const snack: SnackRecord = {
    id: params.id,
    studentId: params.student.id,
    studentNameSnapshot: params.student.name,
    studentEnrollmentSnapshot: params.student.enrollment,
    studentClassSnapshot: params.student.className,
    studentShiftSnapshot: params.student.shift,
    date: params.date,
    shift: params.effectiveShift,
    status: params.wantsSnack ? 'requested' : 'not_requested',
    isExceptional: false,
    updatedAt: params.now,
  };
  if (params.wantsSnack) {
    snack.requestedAt = params.now;
  }
  return snack;
}

function updateNonTerminalSnackIntent(
  existingSnack: SnackRecord,
  wantsSnack: boolean,
  now: ISOTimestamp,
): SnackRecord {
  const updated: SnackRecord = {
    id: existingSnack.id,
    studentId: existingSnack.studentId,
    studentNameSnapshot: existingSnack.studentNameSnapshot,
    studentEnrollmentSnapshot: existingSnack.studentEnrollmentSnapshot,
    studentClassSnapshot: existingSnack.studentClassSnapshot,
    studentShiftSnapshot: existingSnack.studentShiftSnapshot,
    date: existingSnack.date,
    shift: existingSnack.shift,
    status: wantsSnack ? 'requested' : 'not_requested',
    isExceptional: false,
    updatedAt: now,
  };
  if (wantsSnack) {
    updated.requestedAt = now;
  }
  return updated;
}

export function evaluatePortariaEntry(
  params: EvaluatePortariaEntryParams,
): EvaluatePortariaEntryOutput {
  const validDate = assertValidLocalDate(params.date);
  const validMode = assertValidOperationMode(params.operationMode);
  const validMethod = assertValidMethod(params.method);

  if (typeof params.wantsSnack !== 'boolean') {
    throw new SchoolDomainError(
      'VALIDATION_ERROR',
      'Intenção de lanche (wantsSnack) deve ser booleana.',
    );
  }

  if (params.matchDistance !== undefined) {
    if (
      typeof params.matchDistance !== 'number' ||
      !Number.isFinite(params.matchDistance) ||
      params.matchDistance < 0
    ) {
      throw new SchoolDomainError(
        'VALIDATION_ERROR',
        'Distância biométrica inválida.',
      );
    }
  }

  if (!params.student.active) {
    throw new SchoolDomainError(
      'STUDENT_INACTIVE',
      `Aluno "${params.student.name}" está inativo e não pode registrar presença.`,
    );
  }

  const resolution = resolveEffectiveShift(params.student.shift, validMode);
  const { effectiveShift, crossShiftWarning } = resolution;

  const isTerminalSnack =
    params.existingSnack !== null &&
    (params.existingSnack.status === 'delivered' ||
      params.existingSnack.status === 'exceptional');

  // Case 1: New Attendance
  if (params.existingAttendance === null) {
    const attendance: AttendanceRecord = {
      id: params.newAttendanceId,
      studentId: params.student.id,
      studentNameSnapshot: params.student.name,
      studentEnrollmentSnapshot: params.student.enrollment,
      studentClassSnapshot: params.student.className,
      studentShiftSnapshot: params.student.shift,
      date: validDate,
      shift: effectiveShift,
      checkedInAt: params.now,
      method: validMethod,
    };

    if (validMethod === 'face' && params.matchDistance !== undefined) {
      attendance.matchDistance = params.matchDistance;
    }

    let snack: SnackRecord;
    let persistSnack: boolean;
    let alreadyDeliveredSnack = false;

    if (params.existingSnack !== null && isTerminalSnack) {
      snack = params.existingSnack;
      persistSnack = false;
      alreadyDeliveredSnack = true;
    } else if (params.existingSnack !== null) {
      snack = updateNonTerminalSnackIntent(
        params.existingSnack,
        params.wantsSnack,
        params.now,
      );
      persistSnack = true;
    } else {
      snack = buildNewSnackRecord({
        id: params.newSnackId,
        student: params.student,
        date: validDate,
        effectiveShift,
        wantsSnack: params.wantsSnack,
        now: params.now,
      });
      persistSnack = true;
    }

    const result: PortariaEntryResult = {
      outcome: 'checked_in',
      effectiveShift,
      alreadyDeliveredSnack,
      attendance,
      snack,
    };
    if (crossShiftWarning !== undefined) {
      result.crossShiftWarning = crossShiftWarning;
    }

    return {
      result,
      persistAttendance: true,
      persistSnack,
    };
  }

  // Case 2: Duplicate Attendance Attempt
  const existingAttendance = params.existingAttendance;

  if (params.existingSnack !== null && isTerminalSnack) {
    const result: PortariaEntryResult = {
      outcome: 'already_checked_in_snack_delivered',
      effectiveShift,
      alreadyDeliveredSnack: true,
      attendance: existingAttendance,
      snack: params.existingSnack,
    };
    if (crossShiftWarning !== undefined) {
      result.crossShiftWarning = crossShiftWarning;
    }
    return {
      result,
      persistAttendance: false,
      persistSnack: false,
    };
  }

  const desiredStatus = params.wantsSnack ? 'requested' : 'not_requested';

  if (params.existingSnack !== null) {
    if (
      params.allowSnackUpdate === true &&
      params.existingSnack.status !== desiredStatus
    ) {
      const updatedSnack = updateNonTerminalSnackIntent(
        params.existingSnack,
        params.wantsSnack,
        params.now,
      );
      const result: PortariaEntryResult = {
        outcome: 'already_checked_in_snack_updated',
        effectiveShift,
        alreadyDeliveredSnack: false,
        attendance: existingAttendance,
        snack: updatedSnack,
      };
      if (crossShiftWarning !== undefined) {
        result.crossShiftWarning = crossShiftWarning;
      }
      return {
        result,
        persistAttendance: false,
        persistSnack: true,
      };
    }

    const result: PortariaEntryResult = {
      outcome: 'already_checked_in',
      effectiveShift,
      alreadyDeliveredSnack: false,
      attendance: existingAttendance,
      snack: params.existingSnack,
    };
    if (crossShiftWarning !== undefined) {
      result.crossShiftWarning = crossShiftWarning;
    }
    return {
      result,
      persistAttendance: false,
      persistSnack: false,
    };
  }

  // Defensive recovery when attendance existed without a snack record
  const recoveredSnack = buildNewSnackRecord({
    id: params.newSnackId,
    student: params.student,
    date: validDate,
    effectiveShift,
    wantsSnack: params.wantsSnack,
    now: params.now,
  });

  const result: PortariaEntryResult = {
    outcome: params.wantsSnack
      ? 'already_checked_in_snack_updated'
      : 'already_checked_in',
    effectiveShift,
    alreadyDeliveredSnack: false,
    attendance: existingAttendance,
    snack: recoveredSnack,
  };
  if (crossShiftWarning !== undefined) {
    result.crossShiftWarning = crossShiftWarning;
  }

  return {
    result,
    persistAttendance: false,
    persistSnack: true,
  };
}
