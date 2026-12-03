import {
  SchoolDomainError,
  assertValidLocalDate,
  assertValidMethod,
  assertValidOperationMode,
} from './attendanceRules';
import type { SnackLookupResult, SnackPickupResult } from './contracts';
import { resolveEffectiveShift } from './dateShift';
import type {
  AttendanceRecord,
  ISOTimestamp,
  IdentificationMethod,
  LocalDateString,
  Shift,
  ShiftOperationMode,
  SnackRecord,
  Student,
} from './types';

export interface SnackResolutionContext {
  student: Student;
  date: LocalDateString;
  effectiveShift: Shift;
  resolvedFromIntegralFallback: boolean;
  crossShiftWarning?: string;
  snack: SnackRecord | null;
  attendance: AttendanceRecord | null;
}

export interface ResolvePickupContextParams {
  student: Student;
  date: LocalDateString;
  operationMode: ShiftOperationMode;
  primarySnack: SnackRecord | null;
  primaryAttendance: AttendanceRecord | null;
  fallbackSnack: SnackRecord | null;
  fallbackAttendance: AttendanceRecord | null;
}

export function resolvePickupContext(
  params: ResolvePickupContextParams,
): SnackResolutionContext {
  const validDate = assertValidLocalDate(params.date);
  const validMode = assertValidOperationMode(params.operationMode);
  const base = resolveEffectiveShift(params.student.shift, validMode);

  const canUseIntegralFallback =
    params.primarySnack === null &&
    params.student.shift === 'integral' &&
    base.effectiveShift !== 'integral' &&
    (params.fallbackSnack !== null ||
      (params.primaryAttendance === null && params.fallbackAttendance !== null));

  if (canUseIntegralFallback) {
    return {
      student: params.student,
      date: validDate,
      effectiveShift: 'integral',
      resolvedFromIntegralFallback: true,
      snack: params.fallbackSnack,
      attendance: params.fallbackAttendance ?? params.primaryAttendance,
    };
  }

  const context: SnackResolutionContext = {
    student: params.student,
    date: validDate,
    effectiveShift: base.effectiveShift,
    resolvedFromIntegralFallback: false,
    snack: params.primarySnack,
    attendance: params.primaryAttendance,
  };

  if (base.crossShiftWarning !== undefined) {
    context.crossShiftWarning = base.crossShiftWarning;
  }

  return context;
}

function isTerminalSnackStatus(snack: SnackRecord | null): boolean {
  return (
    snack !== null &&
    (snack.status === 'delivered' || snack.status === 'exceptional')
  );
}

export function evaluateSnackLookup(
  context: SnackResolutionContext,
): SnackLookupResult {
  const isBlockedAlreadyDelivered = isTerminalSnackStatus(context.snack);
  const canDeliverNormal =
    context.snack !== null && context.snack.status === 'requested';
  const needsExceptionalRelease =
    context.snack === null || context.snack.status === 'not_requested';

  const result: SnackLookupResult = {
    student: context.student,
    effectiveShift: context.effectiveShift,
    resolvedFromIntegralFallback: context.resolvedFromIntegralFallback,
    snack: context.snack,
    attendance: context.attendance,
    canDeliverNormal,
    needsExceptionalRelease,
    isBlockedAlreadyDelivered,
  };

  if (context.crossShiftWarning !== undefined) {
    result.crossShiftWarning = context.crossShiftWarning;
  }

  return result;
}

function buildBlockedResult(
  context: SnackResolutionContext,
  snack: SnackRecord,
): SnackPickupResult {
  const result: SnackPickupResult = {
    outcome: 'blocked_already_delivered',
    effectiveShift: context.effectiveShift,
    resolvedFromIntegralFallback: context.resolvedFromIntegralFallback,
    snack,
    isExceptional: snack.isExceptional,
    message: snack.isExceptional
      ? 'Lanche já liberado excepcionalmente neste dia e turno.'
      : 'Lanche já retirado neste dia e turno.',
  };

  if (context.crossShiftWarning !== undefined) {
    result.crossShiftWarning = context.crossShiftWarning;
  }
  if (snack.deliveredAt !== undefined) {
    result.deliveredAt = snack.deliveredAt;
  }

  return result;
}

export function evaluateConfirmSnackPickup(
  context: SnackResolutionContext,
  method: IdentificationMethod,
  now: ISOTimestamp,
): { result: SnackPickupResult; updatedSnack: SnackRecord | null } {
  const validMethod = assertValidMethod(method);
  const { snack } = context;

  if (snack !== null && isTerminalSnackStatus(snack)) {
    return {
      updatedSnack: null,
      result: buildBlockedResult(context, snack),
    };
  }

  if (!context.student.active) {
    throw new SchoolDomainError(
      'STUDENT_INACTIVE',
      `Aluno "${context.student.name}" está inativo e não pode retirar lanche.`,
    );
  }

  if (snack !== null && snack.status === 'requested') {
    const updatedSnack: SnackRecord = {
      id: snack.id,
      studentId: snack.studentId,
      studentNameSnapshot: snack.studentNameSnapshot,
      studentEnrollmentSnapshot: snack.studentEnrollmentSnapshot,
      studentClassSnapshot: snack.studentClassSnapshot,
      studentShiftSnapshot: snack.studentShiftSnapshot,
      date: snack.date,
      shift: snack.shift,
      status: 'delivered',
      deliveredAt: now,
      deliveryMethod: validMethod,
      isExceptional: false,
      updatedAt: now,
    };

    if (snack.requestedAt !== undefined) {
      updatedSnack.requestedAt = snack.requestedAt;
    }

    const result: SnackPickupResult = {
      outcome: 'delivered',
      effectiveShift: context.effectiveShift,
      resolvedFromIntegralFallback: context.resolvedFromIntegralFallback,
      snack: updatedSnack,
      deliveredAt: now,
      isExceptional: false,
      message: 'Retirada de lanche confirmada.',
    };

    if (context.crossShiftWarning !== undefined) {
      result.crossShiftWarning = context.crossShiftWarning;
    }

    return { result, updatedSnack };
  }

  const result: SnackPickupResult = {
    outcome: 'needs_exceptional_release',
    effectiveShift: context.effectiveShift,
    resolvedFromIntegralFallback: context.resolvedFromIntegralFallback,
    snack,
    isExceptional: false,
    message:
      'Aluno não solicitou lanche na entrada. Utilize a liberação excepcional se necessário.',
  };

  if (context.crossShiftWarning !== undefined) {
    result.crossShiftWarning = context.crossShiftWarning;
  }

  return { result, updatedSnack: null };
}

export function evaluateReleaseExceptionalSnack(
  context: SnackResolutionContext,
  params: {
    method: IdentificationMethod;
    note?: string;
    now: ISOTimestamp;
    newSnackId: string;
  },
): { result: SnackPickupResult; snackToPersist: SnackRecord | null } {
  const validMethod = assertValidMethod(params.method);
  const { snack } = context;

  if (snack !== null && isTerminalSnackStatus(snack)) {
    return {
      snackToPersist: null,
      result: buildBlockedResult(context, snack),
    };
  }

  if (!context.student.active) {
    throw new SchoolDomainError(
      'STUDENT_INACTIVE',
      `Aluno "${context.student.name}" está inativo e não pode receber liberação excepcional.`,
    );
  }

  if (snack !== null && snack.status === 'requested') {
    throw new SchoolDomainError(
      'SNACK_ALREADY_REQUESTED',
      'Aluno já possui solicitação de lanche; utilize a confirmação normal.',
    );
  }

  const trimmedNote = params.note?.trim();
  const snackToPersist: SnackRecord =
    snack !== null
      ? {
          id: snack.id,
          studentId: snack.studentId,
          studentNameSnapshot: snack.studentNameSnapshot,
          studentEnrollmentSnapshot: snack.studentEnrollmentSnapshot,
          studentClassSnapshot: snack.studentClassSnapshot,
          studentShiftSnapshot: snack.studentShiftSnapshot,
          date: snack.date,
          shift: snack.shift,
          status: 'exceptional',
          deliveredAt: params.now,
          deliveryMethod: validMethod,
          isExceptional: true,
          updatedAt: params.now,
        }
      : {
          id: params.newSnackId,
          studentId: context.student.id,
          studentNameSnapshot: context.student.name,
          studentEnrollmentSnapshot: context.student.enrollment,
          studentClassSnapshot: context.student.className,
          studentShiftSnapshot: context.student.shift,
          date: context.date,
          shift: context.effectiveShift,
          status: 'exceptional',
          deliveredAt: params.now,
          deliveryMethod: validMethod,
          isExceptional: true,
          updatedAt: params.now,
        };

  if (snack?.requestedAt !== undefined) {
    snackToPersist.requestedAt = snack.requestedAt;
  }
  if (trimmedNote) {
    snackToPersist.exceptionalNote = trimmedNote;
  }

  const result: SnackPickupResult = {
    outcome: 'exceptional_released',
    effectiveShift: context.effectiveShift,
    resolvedFromIntegralFallback: context.resolvedFromIntegralFallback,
    snack: snackToPersist,
    deliveredAt: params.now,
    isExceptional: true,
    message: 'Lanche liberado excepcionalmente.',
  };

  if (context.crossShiftWarning !== undefined) {
    result.crossShiftWarning = context.crossShiftWarning;
  }

  return { result, snackToPersist };
}
