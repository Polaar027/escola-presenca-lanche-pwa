export type Shift = 'manha' | 'tarde' | 'integral';
export type ShiftFilter = Shift | 'todos';
export type ShiftOperationMode = 'auto' | Shift;

/** Local calendar date in YYYY-MM-DD (computed strictly in local timezone) */
export type LocalDateString = string;

/** ISO 8601 UTC timestamp for audit ordering/display */
export type ISOTimestamp = string;

export type IdentificationMethod = 'face' | 'manual';

export type SnackStatus =
  | 'not_requested'
  | 'requested'
  | 'delivered'
  | 'exceptional';

export interface Student {
  id: string;
  name: string;
  nameNormalized: string;
  enrollment: string;
  enrollmentNormalized: string;
  className: string;
  shift: Shift;
  descriptors: number[][];
  photoDataUrl?: string;
  active: boolean;
  createdAt: ISOTimestamp;
  updatedAt: ISOTimestamp;
}

export interface AttendanceRecord {
  id: string;
  studentId: string;
  studentNameSnapshot: string;
  studentEnrollmentSnapshot: string;
  studentClassSnapshot: string;
  studentShiftSnapshot: Shift;
  date: LocalDateString;
  shift: Shift;
  checkedInAt: ISOTimestamp;
  method: IdentificationMethod;
  matchDistance?: number;
}

export interface SnackRecord {
  id: string;
  studentId: string;
  studentNameSnapshot: string;
  studentEnrollmentSnapshot: string;
  studentClassSnapshot: string;
  studentShiftSnapshot: Shift;
  date: LocalDateString;
  shift: Shift;
  status: SnackStatus;
  requestedAt?: ISOTimestamp;
  deliveredAt?: ISOTimestamp;
  deliveryMethod?: IdentificationMethod;
  isExceptional: boolean;
  exceptionalNote?: string;
  updatedAt: ISOTimestamp;
}

export interface AppSettings {
  key: 'app_settings';
  matchThreshold: number;
  defaultShiftMode: ShiftOperationMode;
  schoolName: string;
  scanCooldownMs: number;
  updatedAt: ISOTimestamp;
}

export interface BackupPayloadV1 {
  app: 'escola-presenca-lanche-pwa';
  schemaVersion: 1;
  exportedAt: ISOTimestamp;
  data: {
    students: Student[];
    attendances: AttendanceRecord[];
    snacks: SnackRecord[];
    settings: AppSettings[];
  };
}

export const SHIFT_LABELS: Record<Shift, string> = {
  manha: 'Manhã',
  tarde: 'Tarde',
  integral: 'Integral',
};

export const SHIFT_FILTER_LABELS: Record<ShiftFilter, string> = {
  todos: 'Todos',
  manha: 'Manhã',
  tarde: 'Tarde',
  integral: 'Integral',
};

export const SNACK_STATUS_LABELS: Record<SnackStatus, string> = {
  not_requested: 'Não solicitado',
  requested: 'Solicitado',
  delivered: 'Entregue',
  exceptional: 'Liberação excepcional',
};

export const DEFAULT_APP_SETTINGS_VALUES: Omit<AppSettings, 'updatedAt'> = {
  key: 'app_settings',
  matchThreshold: 0.55,
  defaultShiftMode: 'auto',
  schoolName: 'Escola',
  scanCooldownMs: 3000,
};
