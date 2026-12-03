import type {
  AppSettings,
  AttendanceRecord,
  ISOTimestamp,
  IdentificationMethod,
  LocalDateString,
  Shift,
  ShiftFilter,
  ShiftOperationMode,
  SnackRecord,
  SnackStatus,
  Student,
} from './types';

export interface StudentListFilter {
  active?: boolean;
  shift?: ShiftFilter;
  className?: string;
  hasBiometrics?: boolean;
  query?: string;
}

export interface StudentSearchOptions {
  activeOnly?: boolean;
  shift?: ShiftFilter;
  limit?: number;
}

export interface CreateStudentInput {
  name: string;
  enrollment: string;
  className: string;
  shift: Shift;
  descriptors?: number[][];
  photoDataUrl?: string;
  active?: boolean;
}

export type UpdateStudentPatch = Partial<CreateStudentInput>;

export type UpdateSettingsPatch = Partial<
  Omit<AppSettings, 'key' | 'updatedAt'>
>;

export interface PortariaEntryInput {
  studentId: string;
  date: LocalDateString;
  operationMode: ShiftOperationMode;
  wantsSnack: boolean;
  method: IdentificationMethod;
  matchDistance?: number;
  allowSnackUpdate?: boolean;
}

export type PortariaEntryOutcome =
  | 'checked_in'
  | 'already_checked_in'
  | 'already_checked_in_snack_updated'
  | 'already_checked_in_snack_delivered';

export interface PortariaEntryResult {
  outcome: PortariaEntryOutcome;
  effectiveShift: Shift;
  crossShiftWarning?: string;
  alreadyDeliveredSnack?: boolean;
  attendance: AttendanceRecord;
  snack: SnackRecord;
}

export interface SnackLookupResult {
  student: Student;
  effectiveShift: Shift;
  resolvedFromIntegralFallback: boolean;
  crossShiftWarning?: string;
  snack: SnackRecord | null;
  attendance: AttendanceRecord | null;
  canDeliverNormal: boolean;
  needsExceptionalRelease: boolean;
  isBlockedAlreadyDelivered: boolean;
}

export interface ConfirmSnackPickupInput {
  studentId: string;
  date: LocalDateString;
  operationMode: ShiftOperationMode;
  method: IdentificationMethod;
}

export interface ReleaseExceptionalSnackInput {
  studentId: string;
  date: LocalDateString;
  operationMode: ShiftOperationMode;
  method: IdentificationMethod;
  note?: string;
}

export type SnackPickupOutcome =
  | 'delivered'
  | 'exceptional_released'
  | 'blocked_already_delivered'
  | 'needs_exceptional_release';

export interface SnackPickupResult {
  outcome: SnackPickupOutcome;
  effectiveShift: Shift;
  resolvedFromIntegralFallback: boolean;
  crossShiftWarning?: string;
  snack: SnackRecord | null;
  deliveredAt?: ISOTimestamp;
  isExceptional?: boolean;
  message?: string;
}

export interface KitchenDashboardCounts {
  presentCount: number;
  requestedForecastCount: number;
  deliveredNormalCount: number;
  deliveredExceptionalCount: number;
  deliveredTotalCount: number;
  pendingCount: number;
}

export interface KitchenRosterRow {
  studentId: string;
  studentName: string;
  enrollment: string;
  className: string;
  studentShift: Shift;
  effectiveShift: Shift;
  date: LocalDateString;
  present: boolean;
  checkedInAt?: ISOTimestamp;
  attendanceMethod?: IdentificationMethod;
  snackStatus: SnackStatus;
  requestedAt?: ISOTimestamp;
  deliveredAt?: ISOTimestamp;
  deliveryMethod?: IdentificationMethod;
  isExceptional: boolean;
  exceptionalNote?: string;
}

export interface KitchenDashboardData {
  date: LocalDateString;
  shiftFilter: ShiftFilter;
  counts: KitchenDashboardCounts;
  rows: KitchenRosterRow[];
}

export type BackupImportMode = 'replace' | 'merge';

export interface BackupImportSummary {
  mode: BackupImportMode;
  studentsImported: number;
  attendancesImported: number;
  snacksImported: number;
  settingsUpdated: boolean;
}

export interface ISchoolRepository {
  listStudents(filter?: StudentListFilter): Promise<Student[]>;
  getStudentById(id: string): Promise<Student | null>;
  createStudent(input: CreateStudentInput): Promise<Student>;
  updateStudent(id: string, patch: UpdateStudentPatch): Promise<Student>;
  deleteStudent(id: string): Promise<void>;
  searchStudents(
    query: string,
    options?: StudentSearchOptions,
  ): Promise<Student[]>;

  registerPortariaEntry(
    input: PortariaEntryInput,
  ): Promise<PortariaEntryResult>;

  getSnackStatusForPickup(
    studentId: string,
    date: LocalDateString,
    operationMode: ShiftOperationMode,
  ): Promise<SnackLookupResult>;

  confirmSnackPickup(
    input: ConfirmSnackPickupInput,
  ): Promise<SnackPickupResult>;

  releaseExceptionalSnack(
    input: ReleaseExceptionalSnackInput,
  ): Promise<SnackPickupResult>;

  getKitchenDashboard(
    date: LocalDateString,
    shiftFilter: ShiftFilter,
  ): Promise<KitchenDashboardData>;

  getSettings(): Promise<AppSettings>;
  updateSettings(patch: UpdateSettingsPatch): Promise<AppSettings>;
  exportBackupJson(): Promise<string>;
  importBackupJson(
    rawJson: string,
    mode: BackupImportMode,
  ): Promise<BackupImportSummary>;
}

export interface ISchoolService extends ISchoolRepository {
  subscribe?(listener: () => void): () => void;
}

export interface FaceBoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type FaceExtractionStatus =
  | 'ok'
  | 'no_face'
  | 'multiple_faces'
  | 'not_ready'
  | 'error';

export interface FaceExtractionResult {
  status: FaceExtractionStatus;
  descriptor?: number[];
  box?: FaceBoundingBox;
  thumbnailDataUrl?: string;
  message?: string;
}

export type FaceInputSource =
  | HTMLVideoElement
  | HTMLImageElement
  | HTMLCanvasElement;

export interface IFaceRecognitionEngine {
  loadModels(modelsBaseUrl?: string): Promise<void>;
  isReady(): boolean;
  detectAndExtract(input: FaceInputSource): Promise<FaceExtractionResult>;
}

export interface FaceMatchResult {
  matched: boolean;
  student: Student | null;
  distance: number | null;
  threshold: number;
  reason:
    | 'matched'
    | 'no_enrolled_students'
    | 'below_threshold'
    | 'invalid_probe';
}

export const TEST_IDS = {
  nav: {
    portaria: 'nav-portaria',
    refeitorio: 'nav-refeitorio',
    configuracoes: 'nav-configuracoes',
    presencas: 'nav-presencas',
    cozinha: 'nav-cozinha',
    alunos: 'nav-alunos',
    dados: 'nav-dados',
    offlineIndicator: 'offline-indicator',
  },
  presencas: {
    dateInput: 'presencas-date-input',
    shiftFilter: 'presencas-shift-filter',
    classFilter: 'presencas-class-filter',
    searchInput: 'presencas-search-input',
    kpiTotal: 'presencas-kpi-total',
    kpiTurmas: 'presencas-kpi-turmas',
    kpiFacial: 'presencas-kpi-facial',
    byClassList: 'presencas-by-class-list',
  },
  configuracoes: {
    exportBtn: 'config-export-btn',
    passphraseInput: 'config-passphrase-input',
    importInput: 'config-import-input',
    importMode: 'config-import-mode',
    importConfirm: 'config-import-confirm',
    p2pOfferInput: 'config-p2p-offer-input',
    p2pConnectBtn: 'config-p2p-connect-btn',
    p2pAnswerOutput: 'config-p2p-answer-output',
    p2pStatus: 'config-p2p-status',
  },
  dashboard: {
    shell: 'dashboard-shell',
    p2pHostBtn: 'dashboard-p2p-host-btn',
    p2pOfferOutput: 'dashboard-p2p-offer-output',
    p2pAnswerInput: 'dashboard-p2p-answer-input',
    p2pCompleteBtn: 'dashboard-p2p-complete-btn',
    p2pPushStudentsBtn: 'dashboard-p2p-push-students-btn',
    p2pStatus: 'dashboard-p2p-status',
    attendanceExportDate: 'dashboard-attendance-export-date',
    attendanceExportShift: 'dashboard-attendance-export-shift',
    attendanceExportCsvBtn: 'dashboard-attendance-export-csv-btn',
    attendanceExportJsonBtn: 'dashboard-attendance-export-json-btn',
  },
  cantina: {
    shell: 'cantina-shell',
    syncToggleBtn: 'cantina-sync-toggle-btn',
    rosterOnlySnackCount: 'cantina-snack-roster-count',
  },
  portaria: {
    shiftSelect: 'portaria-shift-select',
    searchInput: 'portaria-search-input',
    searchResults: 'portaria-search-results',
    snackYes: 'portaria-snack-yes',
    snackNo: 'portaria-snack-no',
    statusBanner: 'portaria-status-banner',
  },
  refeitorio: {
    shiftSelect: 'refeitorio-shift-select',
    searchInput: 'refeitorio-search-input',
    searchResults: 'refeitorio-search-results',
    confirmPickup: 'refeitorio-confirm-pickup',
    exceptionalRelease: 'refeitorio-exceptional-release',
    statusBanner: 'refeitorio-status-banner',
  },
  cozinha: {
    dateInput: 'cozinha-date-input',
    shiftFilter: 'cozinha-shift-filter',
    kpiPresentes: 'kpi-presentes',
    kpiSolicitados: 'kpi-solicitados',
    kpiEntregues: 'kpi-entregues',
    kpiPendentes: 'kpi-pendentes',
    rosterList: 'cozinha-roster-list',
  },
  alunos: {
    formName: 'aluno-form-name',
    formEnrollment: 'aluno-form-enrollment',
    formClass: 'aluno-form-class',
    formShift: 'aluno-form-shift',
    captureFace: 'aluno-capture-face',
    uploadPhoto: 'aluno-upload-photo',
    saveBtn: 'aluno-save-btn',
    list: 'alunos-list',
  },
  dados: {
    exportBtn: 'dados-export-btn',
    importInput: 'dados-import-input',
    importMode: 'dados-import-mode',
    importConfirm: 'dados-import-confirm',
    thresholdInput: 'dados-threshold-input',
    saveSettings: 'dados-save-settings',
  },
} as const;
