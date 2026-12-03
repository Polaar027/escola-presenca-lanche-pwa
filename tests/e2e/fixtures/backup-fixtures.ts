import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURES_DIR = path.dirname(fileURLToPath(import.meta.url));

export const FIXTURE_PATHS = {
  FACE_A_Y4M: path.resolve(FIXTURES_DIR, 'face-a.y4m'),
  FACE_B_Y4M: path.resolve(FIXTURES_DIR, 'face-b.y4m'),
  NO_FACE_Y4M: path.resolve(FIXTURES_DIR, 'no-face.y4m'),
  MULTI_FACE_Y4M: path.resolve(FIXTURES_DIR, 'multi-face.y4m'),
  FACE_A_PNG: path.resolve(FIXTURES_DIR, 'face-a.png'),
  FACE_B_PNG: path.resolve(FIXTURES_DIR, 'face-b.png'),
} as const;

export type Shift = 'manha' | 'tarde' | 'integral';
export type ShiftFilter = Shift | 'todos';
export type ShiftOperationMode = 'auto' | Shift;
export type LocalDateString = string;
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

export interface BackupPayloadOverrides {
  exportedAt?: ISOTimestamp;
  data?: {
    students?: Student[];
    attendances?: AttendanceRecord[];
    snacks?: SnackRecord[];
    settings?: AppSettings[] | Partial<Omit<AppSettings, 'key'>>;
  };
}

export type InvalidBackupKind =
  | 'invalid_json'
  | 'wrong_app'
  | 'wrong_schema_version'
  | 'missing_data_students'
  | 'non_128d_descriptor'
  | 'non_finite_descriptor'
  | 'float32_object_map_descriptor';

const DESCRIPTOR_DIM = 128;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

function normalizeEnrollment(value: string): string {
  return normalizeText(value);
}

export function euclideanDistance(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) {
    throw new RangeError(
      `Descriptor dimension mismatch: ${a.length} vs ${b.length}`,
    );
  }
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    const diff = a[i]! - b[i]!;
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

function hashSeedToUint32(seed: number): number {
  const truncated = Math.trunc(seed);
  if (!Number.isFinite(truncated)) {
    throw new RangeError(`seed must be a finite number, got ${seed}`);
  }
  const abs = Math.abs(truncated);
  const lo = abs >>> 0;
  const hi = Math.floor(abs / 0x100000000) >>> 0;
  const signMix = truncated < 0 ? 0x9e3779b9 : 0x517cc1b7;

  let h = (lo ^ signMix) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = (h ^ hi) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h;
}

export function makeSyntheticDescriptor(seed: number): number[] {
  const rng = mulberry32(hashSeedToUint32(seed));
  const vec: number[] = new Array<number>(DESCRIPTOR_DIM);
  let normSq = 0;

  for (let i = 0; i < DESCRIPTOR_DIM; i += 1) {
    const v = rng() * 2 - 1;
    vec[i] = v;
    normSq += v * v;
  }

  const norm = Math.sqrt(normSq);
  if (!Number.isFinite(norm) || norm < 1e-12) {
    const fallback = new Array<number>(DESCRIPTOR_DIM).fill(0);
    fallback[0] = 1;
    return fallback;
  }

  for (let i = 0; i < DESCRIPTOR_DIM; i += 1) {
    vec[i] = vec[i]! / norm;
  }
  return vec;
}

export function perturbDescriptor(
  base: readonly number[],
  targetDistance: number,
): number[] {
  if (base.length !== DESCRIPTOR_DIM) {
    throw new RangeError(
      `Expected ${DESCRIPTOR_DIM}-d base descriptor, got ${base.length}`,
    );
  }
  for (let i = 0; i < base.length; i += 1) {
    if (!Number.isFinite(base[i])) {
      throw new RangeError(`Base descriptor contains non-finite value at ${i}`);
    }
  }
  if (!Number.isFinite(targetDistance) || targetDistance < 0) {
    throw new RangeError(
      `targetDistance must be a non-negative finite number, got ${targetDistance}`,
    );
  }
  if (targetDistance === 0) {
    return [...base];
  }

  let baseNormSq = 0;
  for (let i = 0; i < DESCRIPTOR_DIM; i += 1) {
    baseNormSq += base[i]! * base[i]!;
  }

  const candidateSeeds = [99991, 131071, 524287];
  let unitPerp: number[] | null = null;

  for (const seed of candidateSeeds) {
    const w = makeSyntheticDescriptor(seed);
    const perp = new Array<number>(DESCRIPTOR_DIM);

    if (baseNormSq > 1e-24) {
      let dot = 0;
      for (let i = 0; i < DESCRIPTOR_DIM; i += 1) {
        dot += w[i]! * base[i]!;
      }
      const proj = dot / baseNormSq;
      for (let i = 0; i < DESCRIPTOR_DIM; i += 1) {
        perp[i] = w[i]! - proj * base[i]!;
      }
    } else {
      for (let i = 0; i < DESCRIPTOR_DIM; i += 1) {
        perp[i] = w[i]!;
      }
    }

    let perpNormSq = 0;
    for (let i = 0; i < DESCRIPTOR_DIM; i += 1) {
      perpNormSq += perp[i]! * perp[i]!;
    }
    const perpNorm = Math.sqrt(perpNormSq);

    if (perpNorm > 1e-9) {
      for (let i = 0; i < DESCRIPTOR_DIM; i += 1) {
        perp[i] = perp[i]! / perpNorm;
      }
      unitPerp = perp;
      break;
    }
  }

  if (!unitPerp) {
    // Deterministic basis vector orthogonalization fallback
    const fallback = new Array<number>(DESCRIPTOR_DIM).fill(0);
    fallback[0] = 1;
    unitPerp = fallback;
  }

  const result = new Array<number>(DESCRIPTOR_DIM);
  for (let i = 0; i < DESCRIPTOR_DIM; i += 1) {
    result[i] = base[i]! + targetDistance * unitPerp[i]!;
  }
  return result;
}

export function makeSyntheticStudent(overrides: Partial<Student> = {}): Student {
  const now = '2026-11-17T12:00:00.000Z';
  const name = overrides.name ?? 'Ana Beatriz Souza';
  const enrollment = overrides.enrollment ?? '2026001';

  return {
    id: overrides.id ?? 'student-synthetic-1',
    name,
    nameNormalized: overrides.nameNormalized ?? normalizeText(name),
    enrollment,
    enrollmentNormalized:
      overrides.enrollmentNormalized ?? normalizeEnrollment(enrollment),
    className: overrides.className ?? '5º Ano A',
    shift: overrides.shift ?? 'manha',
    descriptors: overrides.descriptors ?? [makeSyntheticDescriptor(1)],
    ...(overrides.photoDataUrl !== undefined
      ? { photoDataUrl: overrides.photoDataUrl }
      : {}),
    active: overrides.active ?? true,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
  };
}

export function makeBackupPayloadV1(
  overrides: BackupPayloadOverrides = {},
): BackupPayloadV1 {
  const exportedAt = overrides.exportedAt ?? '2026-11-17T12:00:00.000Z';
  const defaultSettings: AppSettings = {
    key: 'app_settings',
    matchThreshold: 0.55,
    defaultShiftMode: 'auto',
    schoolName: 'Escola',
    scanCooldownMs: 3000,
    updatedAt: exportedAt,
  };

  let resolvedSettings: AppSettings[];
  const rawSettings = overrides.data?.settings;
  if (Array.isArray(rawSettings)) {
    resolvedSettings = rawSettings;
  } else if (rawSettings) {
    resolvedSettings = [
      {
        ...defaultSettings,
        ...rawSettings,
        key: 'app_settings',
      },
    ];
  } else {
    resolvedSettings = [defaultSettings];
  }

  return {
    app: 'escola-presenca-lanche-pwa',
    schemaVersion: 1,
    exportedAt,
    data: {
      students: overrides.data?.students ?? [],
      attendances: overrides.data?.attendances ?? [],
      snacks: overrides.data?.snacks ?? [],
      settings: resolvedSettings,
    },
  };
}

export function makeInvalidBackupJson(kind: InvalidBackupKind): string {
  switch (kind) {
    case 'invalid_json':
      return '{ "app": "escola-presenca-lanche-pwa", "schemaVersion": 1, broken';

    case 'wrong_app': {
      const valid = makeBackupPayloadV1({
        data: { students: [makeSyntheticStudent()] },
      });
      return JSON.stringify({
        ...valid,
        app: 'other-unrelated-app',
      });
    }

    case 'wrong_schema_version': {
      const valid = makeBackupPayloadV1({
        data: { students: [makeSyntheticStudent()] },
      });
      return JSON.stringify({
        ...valid,
        schemaVersion: 2,
      });
    }

    case 'missing_data_students': {
      const valid = makeBackupPayloadV1();
      const { students: _omit, ...restData } = valid.data;
      void _omit;
      return JSON.stringify({
        ...valid,
        data: restData,
      });
    }

    case 'non_128d_descriptor': {
      const badStudent = makeSyntheticStudent({
        descriptors: [new Array<number>(64).fill(0.1)],
      });
      return JSON.stringify(
        makeBackupPayloadV1({
          data: { students: [badStudent] },
        }),
      );
    }

    case 'non_finite_descriptor': {
      const base = makeSyntheticDescriptor(7);
      const corrupted: Array<number | null> = [...base];
      corrupted[0] = null;
      const valid = makeBackupPayloadV1({
        data: { students: [makeSyntheticStudent()] },
      });
      const cloned = JSON.parse(JSON.stringify(valid)) as {
        data: { students: Array<{ descriptors: unknown[] }> };
      };
      cloned.data.students[0]!.descriptors = [corrupted];
      return JSON.stringify(cloned);
    }

    case 'float32_object_map_descriptor': {
      const base = makeSyntheticDescriptor(3);
      const objectMap = Object.fromEntries(
        base.map((val, idx) => [String(idx), val]),
      );
      const valid = makeBackupPayloadV1({
        data: { students: [makeSyntheticStudent()] },
      });
      const cloned = JSON.parse(JSON.stringify(valid)) as {
        data: { students: Array<{ descriptors: unknown[] }> };
      };
      cloned.data.students[0]!.descriptors = [objectMap];
      return JSON.stringify(cloned);
    }
  }
}
