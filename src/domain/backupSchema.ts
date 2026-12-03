import { normalizeEnrollment, normalizeText } from './dateShift';
import {
  type AppSettings,
  type AttendanceRecord,
  type BackupPayloadV1,
  type ISOTimestamp,
  type IdentificationMethod,
  type LocalDateString,
  type Shift,
  type ShiftOperationMode,
  type SnackRecord,
  type SnackStatus,
  type Student,
} from './types';

export const BACKUP_APP_ID = 'escola-presenca-lanche-pwa' as const;
export const BACKUP_SCHEMA_VERSION = 1 as const;
export const EXPECTED_DESCRIPTOR_DIMENSION = 128;

export class BackupValidationError extends Error {
  readonly issues: string[];

  constructor(message: string, issues: string[] = [message]) {
    super(message);
    this.name = 'BackupValidationError';
    this.issues = issues;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const LOCAL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T/;

export function isValidLocalDateString(value: unknown): value is LocalDateString {
  if (typeof value !== 'string' || !LOCAL_DATE_RE.test(value)) {
    return false;
  }
  const [yStr, mStr, dStr] = value.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(y, m - 1, d);
  return (
    dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d
  );
}

export function isValidISOTimestamp(value: unknown): value is ISOTimestamp {
  return (
    typeof value === 'string' &&
    ISO_TIMESTAMP_RE.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

function isShift(value: unknown): value is Shift {
  return value === 'manha' || value === 'tarde' || value === 'integral';
}

function isShiftOperationMode(value: unknown): value is ShiftOperationMode {
  return value === 'auto' || isShift(value);
}

function isIdentificationMethod(value: unknown): value is IdentificationMethod {
  return value === 'face' || value === 'manual';
}

function isSnackStatus(value: unknown): value is SnackStatus {
  return (
    value === 'not_requested' ||
    value === 'requested' ||
    value === 'delivered' ||
    value === 'exceptional'
  );
}

export function serializeDescriptorsToNumberArrays(
  descriptors: unknown,
  expectedDim = EXPECTED_DESCRIPTOR_DIMENSION,
): number[][] {
  if (!Array.isArray(descriptors)) {
    throw new BackupValidationError('Descritores do aluno devem ser um array.');
  }

  return descriptors.map((item, idx) => {
    const isArrayLike =
      Array.isArray(item) ||
      (ArrayBuffer.isView(item) && !(item instanceof DataView));
    if (!isArrayLike) {
      throw new BackupValidationError(
        `Descritor #${idx} não é um array ou TypedArray válido.`,
      );
    }
    const arr = Array.from(item as ArrayLike<number>);
    if (arr.length !== expectedDim) {
      throw new BackupValidationError(
        `Descritor #${idx} possui ${arr.length} dimensões (esperado ${expectedDim}).`,
      );
    }
    for (let i = 0; i < arr.length; i += 1) {
      if (typeof arr[i] !== 'number' || !Number.isFinite(arr[i])) {
        throw new BackupValidationError(
          `Descritor #${idx} contém valor inválido na posição ${i}.`,
        );
      }
    }
    return arr;
  });
}

export function validateDescriptorsForImport(
  descriptors: unknown,
  studentIndex: number,
  expectedDim = EXPECTED_DESCRIPTOR_DIMENSION,
): number[][] {
  if (!Array.isArray(descriptors)) {
    throw new BackupValidationError(
      `students[${studentIndex}].descriptors deve ser um array.`,
    );
  }

  return descriptors.map((item, descIdx) => {
    if (!Array.isArray(item)) {
      throw new BackupValidationError(
        `students[${studentIndex}].descriptors[${descIdx}] deve ser um array numérico.`,
      );
    }
    if (item.length !== expectedDim) {
      throw new BackupValidationError(
        `students[${studentIndex}].descriptors[${descIdx}] deve ter exatamente ${expectedDim} dimensões.`,
      );
    }
    const out: number[] = new Array(expectedDim);
    for (let i = 0; i < expectedDim; i += 1) {
      const value = item[i];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new BackupValidationError(
          `students[${studentIndex}].descriptors[${descIdx}][${i}] deve ser um número finito.`,
        );
      }
      out[i] = value;
    }
    return out;
  });
}

function sanitizeStudentForExport(student: Student): Student {
  const clean: Student = {
    id: student.id,
    name: student.name,
    nameNormalized: student.nameNormalized || normalizeText(student.name),
    enrollment: student.enrollment,
    enrollmentNormalized:
      student.enrollmentNormalized || normalizeEnrollment(student.enrollment),
    className: student.className,
    shift: student.shift,
    descriptors: serializeDescriptorsToNumberArrays(student.descriptors),
    active: student.active,
    createdAt: student.createdAt,
    updatedAt: student.updatedAt,
  };
  if (student.photoDataUrl !== undefined) {
    clean.photoDataUrl = student.photoDataUrl;
  }
  return clean;
}

function sanitizeAttendanceForExport(
  attendance: AttendanceRecord,
): AttendanceRecord {
  const clean: AttendanceRecord = {
    id: attendance.id,
    studentId: attendance.studentId,
    studentNameSnapshot: attendance.studentNameSnapshot,
    studentEnrollmentSnapshot: attendance.studentEnrollmentSnapshot,
    studentClassSnapshot: attendance.studentClassSnapshot,
    studentShiftSnapshot: attendance.studentShiftSnapshot,
    date: attendance.date,
    shift: attendance.shift,
    checkedInAt: attendance.checkedInAt,
    method: attendance.method,
  };
  if (attendance.matchDistance !== undefined) {
    clean.matchDistance = attendance.matchDistance;
  }
  return clean;
}

function sanitizeSnackForExport(snack: SnackRecord): SnackRecord {
  const clean: SnackRecord = {
    id: snack.id,
    studentId: snack.studentId,
    studentNameSnapshot: snack.studentNameSnapshot,
    studentEnrollmentSnapshot: snack.studentEnrollmentSnapshot,
    studentClassSnapshot: snack.studentClassSnapshot,
    studentShiftSnapshot: snack.studentShiftSnapshot,
    date: snack.date,
    shift: snack.shift,
    status: snack.status,
    isExceptional: snack.isExceptional,
    updatedAt: snack.updatedAt,
  };
  if (snack.requestedAt !== undefined) {
    clean.requestedAt = snack.requestedAt;
  }
  if (snack.deliveredAt !== undefined) {
    clean.deliveredAt = snack.deliveredAt;
  }
  if (snack.deliveryMethod !== undefined) {
    clean.deliveryMethod = snack.deliveryMethod;
  }
  if (snack.exceptionalNote !== undefined) {
    clean.exceptionalNote = snack.exceptionalNote;
  }
  return clean;
}

function sanitizeSettingsForExport(settings: AppSettings): AppSettings {
  return {
    key: settings.key,
    matchThreshold: settings.matchThreshold,
    defaultShiftMode: settings.defaultShiftMode,
    schoolName: settings.schoolName,
    scanCooldownMs: settings.scanCooldownMs,
    updatedAt: settings.updatedAt,
  };
}

export function buildBackupPayloadV1(input: {
  students: readonly Student[];
  attendances: readonly AttendanceRecord[];
  snacks: readonly SnackRecord[];
  settings: readonly AppSettings[];
  exportedAt?: ISOTimestamp;
}): BackupPayloadV1 {
  const students = input.students
    .map(sanitizeStudentForExport)
    .sort((a, b) => {
      if (a.createdAt !== b.createdAt) {
        return a.createdAt.localeCompare(b.createdAt);
      }
      return a.id.localeCompare(b.id);
    });

  const attendances = input.attendances
    .map(sanitizeAttendanceForExport)
    .sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      if (a.shift !== b.shift) return a.shift.localeCompare(b.shift);
      if (a.studentId !== b.studentId) {
        return a.studentId.localeCompare(b.studentId);
      }
      return a.id.localeCompare(b.id);
    });

  const snacks = input.snacks
    .map(sanitizeSnackForExport)
    .sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      if (a.shift !== b.shift) return a.shift.localeCompare(b.shift);
      if (a.studentId !== b.studentId) {
        return a.studentId.localeCompare(b.studentId);
      }
      return a.id.localeCompare(b.id);
    });

  const settings = input.settings
    .map(sanitizeSettingsForExport)
    .sort((a, b) => a.key.localeCompare(b.key));

  return {
    app: BACKUP_APP_ID,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    data: {
      students,
      attendances,
      snacks,
      settings,
    },
  };
}

export function parseAndValidateBackupJson(
  rawJson: string,
  options?: { expectedDescriptorDimension?: number },
): BackupPayloadV1 {
  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    throw new BackupValidationError('Conteúdo JSON de backup vazio.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new BackupValidationError(`JSON inválido: ${detail}`);
  }

  if (!isPlainObject(parsed)) {
    throw new BackupValidationError(
      'Estrutura raiz do backup deve ser um objeto JSON.',
    );
  }

  if (parsed.app !== BACKUP_APP_ID) {
    throw new BackupValidationError(
      `Identificador de aplicativo inválido: esperado "${BACKUP_APP_ID}".`,
    );
  }

  if (parsed.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    throw new BackupValidationError(
      `Versão de schema não suportada: esperado ${BACKUP_SCHEMA_VERSION}.`,
    );
  }

  if (!isValidISOTimestamp(parsed.exportedAt)) {
    throw new BackupValidationError(
      'Campo exportedAt inválido (esperado timestamp ISO 8601).',
    );
  }

  if (!isPlainObject(parsed.data)) {
    throw new BackupValidationError('Campo data do backup deve ser um objeto.');
  }

  const { data } = parsed;
  if (
    !Array.isArray(data.students) ||
    !Array.isArray(data.attendances) ||
    !Array.isArray(data.snacks) ||
    !Array.isArray(data.settings)
  ) {
    throw new BackupValidationError(
      'Campos data.students, data.attendances, data.snacks e data.settings devem ser arrays.',
    );
  }

  const expectedDim =
    options?.expectedDescriptorDimension ?? EXPECTED_DESCRIPTOR_DIMENSION;

  // Validate students
  const seenStudentIds = new Set<string>();
  const seenEnrollments = new Set<string>();
  const students: Student[] = data.students.map((raw, idx) => {
    if (!isPlainObject(raw)) {
      throw new BackupValidationError(`students[${idx}] deve ser um objeto.`);
    }
    if (typeof raw.id !== 'string' || raw.id.trim().length === 0) {
      throw new BackupValidationError(
        `students[${idx}].id deve ser uma string não vazia.`,
      );
    }
    if (seenStudentIds.has(raw.id)) {
      throw new BackupValidationError(
        `ID de aluno duplicado no backup: "${raw.id}".`,
      );
    }
    seenStudentIds.add(raw.id);

    if (typeof raw.name !== 'string' || raw.name.trim().length === 0) {
      throw new BackupValidationError(
        `students[${idx}].name deve ser uma string não vazia.`,
      );
    }
    const name = raw.name.trim();
    const canonicalNameNorm = normalizeText(name);
    if (!canonicalNameNorm) {
      throw new BackupValidationError(
        `students[${idx}].name normalizado não pode ser vazio.`,
      );
    }
    if (
      raw.nameNormalized !== undefined &&
      typeof raw.nameNormalized !== 'string'
    ) {
      throw new BackupValidationError(
        `students[${idx}].nameNormalized deve ser string.`,
      );
    }

    if (
      typeof raw.enrollment !== 'string' ||
      raw.enrollment.trim().length === 0
    ) {
      throw new BackupValidationError(
        `students[${idx}].enrollment deve ser uma string não vazia.`,
      );
    }
    const enrollment = raw.enrollment.trim();
    const canonicalEnrollNorm = normalizeEnrollment(enrollment);
    if (!canonicalEnrollNorm) {
      throw new BackupValidationError(
        `students[${idx}].enrollment normalizado não pode ser vazio.`,
      );
    }
    if (raw.enrollmentNormalized !== undefined) {
      if (
        typeof raw.enrollmentNormalized !== 'string' ||
        raw.enrollmentNormalized !== canonicalEnrollNorm
      ) {
        throw new BackupValidationError(
          `students[${idx}].enrollmentNormalized inconsistente com enrollment.`,
        );
      }
    }
    if (seenEnrollments.has(canonicalEnrollNorm)) {
      throw new BackupValidationError(
        `Matrícula normalizada duplicada no backup: "${canonicalEnrollNorm}".`,
      );
    }
    seenEnrollments.add(canonicalEnrollNorm);

    if (typeof raw.className !== 'string') {
      throw new BackupValidationError(
        `students[${idx}].className deve ser uma string.`,
      );
    }
    if (!isShift(raw.shift)) {
      throw new BackupValidationError(`students[${idx}].shift inválido.`);
    }
    const descriptors = validateDescriptorsForImport(
      raw.descriptors,
      idx,
      expectedDim,
    );

    if (raw.photoDataUrl !== undefined && typeof raw.photoDataUrl !== 'string') {
      throw new BackupValidationError(
        `students[${idx}].photoDataUrl deve ser string.`,
      );
    }
    if (typeof raw.active !== 'boolean') {
      throw new BackupValidationError(
        `students[${idx}].active deve ser booleano.`,
      );
    }
    if (!isValidISOTimestamp(raw.createdAt) || !isValidISOTimestamp(raw.updatedAt)) {
      throw new BackupValidationError(
        `students[${idx}] possui createdAt/updatedAt inválido.`,
      );
    }

    const student: Student = {
      id: raw.id,
      name,
      nameNormalized: canonicalNameNorm,
      enrollment,
      enrollmentNormalized: canonicalEnrollNorm,
      className: raw.className.trim(),
      shift: raw.shift,
      descriptors,
      active: raw.active,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
    };
    if (raw.photoDataUrl !== undefined && raw.photoDataUrl.trim().length > 0) {
      student.photoDataUrl = raw.photoDataUrl.trim();
    }
    return student;
  });

  // Validate attendances
  const seenAttIds = new Set<string>();
  const seenAttKeys = new Set<string>();
  const attendances: AttendanceRecord[] = data.attendances.map((raw, idx) => {
    if (!isPlainObject(raw)) {
      throw new BackupValidationError(`attendances[${idx}] deve ser um objeto.`);
    }
    if (typeof raw.id !== 'string' || raw.id.trim().length === 0) {
      throw new BackupValidationError(
        `attendances[${idx}].id deve ser uma string não vazia.`,
      );
    }
    if (seenAttIds.has(raw.id)) {
      throw new BackupValidationError(
        `ID de presença duplicado no backup: "${raw.id}".`,
      );
    }
    seenAttIds.add(raw.id);

    if (typeof raw.studentId !== 'string' || raw.studentId.trim().length === 0) {
      throw new BackupValidationError(
        `attendances[${idx}].studentId deve ser uma string não vazia.`,
      );
    }
    if (
      typeof raw.studentNameSnapshot !== 'string' ||
      raw.studentNameSnapshot.trim().length === 0 ||
      typeof raw.studentEnrollmentSnapshot !== 'string' ||
      raw.studentEnrollmentSnapshot.trim().length === 0 ||
      typeof raw.studentClassSnapshot !== 'string' ||
      !isShift(raw.studentShiftSnapshot)
    ) {
      throw new BackupValidationError(
        `attendances[${idx}] possui campos snapshot do aluno inválidos.`,
      );
    }
    if (!isValidLocalDateString(raw.date)) {
      throw new BackupValidationError(`attendances[${idx}].date inválido.`);
    }
    if (!isShift(raw.shift)) {
      throw new BackupValidationError(`attendances[${idx}].shift inválido.`);
    }

    const uniqueKey = `${raw.studentId}::${raw.date}::${raw.shift}`;
    if (seenAttKeys.has(uniqueKey)) {
      throw new BackupValidationError(
        `Presença duplicada no backup para (studentId, date, shift): "${uniqueKey}".`,
      );
    }
    seenAttKeys.add(uniqueKey);

    if (!isValidISOTimestamp(raw.checkedInAt)) {
      throw new BackupValidationError(
        `attendances[${idx}].checkedInAt inválido.`,
      );
    }
    if (!isIdentificationMethod(raw.method)) {
      throw new BackupValidationError(`attendances[${idx}].method inválido.`);
    }
    if (
      raw.matchDistance !== undefined &&
      (typeof raw.matchDistance !== 'number' ||
        !Number.isFinite(raw.matchDistance) ||
        raw.matchDistance < 0)
    ) {
      throw new BackupValidationError(
        `attendances[${idx}].matchDistance inválido.`,
      );
    }

    const record: AttendanceRecord = {
      id: raw.id,
      studentId: raw.studentId,
      studentNameSnapshot: raw.studentNameSnapshot,
      studentEnrollmentSnapshot: raw.studentEnrollmentSnapshot,
      studentClassSnapshot: raw.studentClassSnapshot,
      studentShiftSnapshot: raw.studentShiftSnapshot,
      date: raw.date,
      shift: raw.shift,
      checkedInAt: raw.checkedInAt,
      method: raw.method,
    };
    if (raw.matchDistance !== undefined) {
      record.matchDistance = raw.matchDistance;
    }
    return record;
  });

  // Validate snacks
  const seenSnackIds = new Set<string>();
  const seenSnackKeys = new Set<string>();
  const snacks: SnackRecord[] = data.snacks.map((raw, idx) => {
    if (!isPlainObject(raw)) {
      throw new BackupValidationError(`snacks[${idx}] deve ser um objeto.`);
    }
    if (typeof raw.id !== 'string' || raw.id.trim().length === 0) {
      throw new BackupValidationError(
        `snacks[${idx}].id deve ser uma string não vazia.`,
      );
    }
    if (seenSnackIds.has(raw.id)) {
      throw new BackupValidationError(
        `ID de lanche duplicado no backup: "${raw.id}".`,
      );
    }
    seenSnackIds.add(raw.id);

    if (typeof raw.studentId !== 'string' || raw.studentId.trim().length === 0) {
      throw new BackupValidationError(
        `snacks[${idx}].studentId deve ser uma string não vazia.`,
      );
    }
    if (
      typeof raw.studentNameSnapshot !== 'string' ||
      raw.studentNameSnapshot.trim().length === 0 ||
      typeof raw.studentEnrollmentSnapshot !== 'string' ||
      raw.studentEnrollmentSnapshot.trim().length === 0 ||
      typeof raw.studentClassSnapshot !== 'string' ||
      !isShift(raw.studentShiftSnapshot)
    ) {
      throw new BackupValidationError(
        `snacks[${idx}] possui campos snapshot do aluno inválidos.`,
      );
    }
    if (!isValidLocalDateString(raw.date)) {
      throw new BackupValidationError(`snacks[${idx}].date inválido.`);
    }
    if (!isShift(raw.shift)) {
      throw new BackupValidationError(`snacks[${idx}].shift inválido.`);
    }

    const uniqueKey = `${raw.studentId}::${raw.date}::${raw.shift}`;
    if (seenSnackKeys.has(uniqueKey)) {
      throw new BackupValidationError(
        `Registro de lanche duplicado no backup para (studentId, date, shift): "${uniqueKey}".`,
      );
    }
    seenSnackKeys.add(uniqueKey);

    if (!isSnackStatus(raw.status)) {
      throw new BackupValidationError(`snacks[${idx}].status inválido.`);
    }
    if (typeof raw.isExceptional !== 'boolean') {
      throw new BackupValidationError(
        `snacks[${idx}].isExceptional deve ser booleano.`,
      );
    }
    if (raw.isExceptional !== (raw.status === 'exceptional')) {
      throw new BackupValidationError(
        `snacks[${idx}].isExceptional inconsistente com status "${raw.status}".`,
      );
    }

    const isDeliveredState =
      raw.status === 'delivered' || raw.status === 'exceptional';
    if (isDeliveredState) {
      if (!isValidISOTimestamp(raw.deliveredAt)) {
        throw new BackupValidationError(
          `snacks[${idx}].deliveredAt é obrigatório quando status é "${raw.status}".`,
        );
      }
    } else {
      if (raw.deliveredAt !== undefined) {
        throw new BackupValidationError(
          `snacks[${idx}].deliveredAt não pode estar definido quando status é "${raw.status}".`,
        );
      }
      if (raw.deliveryMethod !== undefined) {
        throw new BackupValidationError(
          `snacks[${idx}].deliveryMethod não pode estar definido quando status é "${raw.status}".`,
        );
      }
    }

    if (raw.requestedAt !== undefined && !isValidISOTimestamp(raw.requestedAt)) {
      throw new BackupValidationError(`snacks[${idx}].requestedAt inválido.`);
    }
    if (
      raw.deliveryMethod !== undefined &&
      !isIdentificationMethod(raw.deliveryMethod)
    ) {
      throw new BackupValidationError(`snacks[${idx}].deliveryMethod inválido.`);
    }
    if (
      raw.exceptionalNote !== undefined &&
      typeof raw.exceptionalNote !== 'string'
    ) {
      throw new BackupValidationError(
        `snacks[${idx}].exceptionalNote deve ser string.`,
      );
    }
    if (!isValidISOTimestamp(raw.updatedAt)) {
      throw new BackupValidationError(`snacks[${idx}].updatedAt inválido.`);
    }

    const record: SnackRecord = {
      id: raw.id,
      studentId: raw.studentId,
      studentNameSnapshot: raw.studentNameSnapshot,
      studentEnrollmentSnapshot: raw.studentEnrollmentSnapshot,
      studentClassSnapshot: raw.studentClassSnapshot,
      studentShiftSnapshot: raw.studentShiftSnapshot,
      date: raw.date,
      shift: raw.shift,
      status: raw.status,
      isExceptional: raw.isExceptional,
      updatedAt: raw.updatedAt,
    };

    if (raw.requestedAt !== undefined) {
      record.requestedAt = raw.requestedAt;
    }
    if (isValidISOTimestamp(raw.deliveredAt)) {
      record.deliveredAt = raw.deliveredAt;
    }
    if (isIdentificationMethod(raw.deliveryMethod)) {
      record.deliveryMethod = raw.deliveryMethod;
    }
    if (raw.exceptionalNote !== undefined) {
      record.exceptionalNote = raw.exceptionalNote;
    }

    return record;
  });

  // Validate settings
  if (data.settings.length > 1) {
    throw new BackupValidationError(
      'Campo data.settings não pode conter mais de um registro.',
    );
  }

  const settings: AppSettings[] = data.settings.map((raw, idx) => {
    if (!isPlainObject(raw)) {
      throw new BackupValidationError(`settings[${idx}] deve ser um objeto.`);
    }
    if (raw.key !== 'app_settings') {
      throw new BackupValidationError(
        `settings[${idx}].key deve ser "app_settings".`,
      );
    }
    if (
      typeof raw.matchThreshold !== 'number' ||
      !Number.isFinite(raw.matchThreshold) ||
      raw.matchThreshold < 0.3 ||
      raw.matchThreshold > 0.8
    ) {
      throw new BackupValidationError(
        `settings[${idx}].matchThreshold deve estar entre 0.30 e 0.80.`,
      );
    }
    if (!isShiftOperationMode(raw.defaultShiftMode)) {
      throw new BackupValidationError(
        `settings[${idx}].defaultShiftMode inválido.`,
      );
    }
    if (typeof raw.schoolName !== 'string') {
      throw new BackupValidationError(
        `settings[${idx}].schoolName deve ser string.`,
      );
    }
    if (
      typeof raw.scanCooldownMs !== 'number' ||
      !Number.isFinite(raw.scanCooldownMs) ||
      raw.scanCooldownMs < 0
    ) {
      throw new BackupValidationError(
        `settings[${idx}].scanCooldownMs deve ser um número >= 0.`,
      );
    }
    if (!isValidISOTimestamp(raw.updatedAt)) {
      throw new BackupValidationError(`settings[${idx}].updatedAt inválido.`);
    }

    return {
      key: 'app_settings',
      matchThreshold: raw.matchThreshold,
      defaultShiftMode: raw.defaultShiftMode,
      schoolName: raw.schoolName,
      scanCooldownMs: raw.scanCooldownMs,
      updatedAt: raw.updatedAt,
    };
  });

  return {
    app: BACKUP_APP_ID,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: parsed.exportedAt,
    data: {
      students,
      attendances,
      snacks,
      settings,
    },
  };
}
