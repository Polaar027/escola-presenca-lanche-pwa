import { getStore } from '@netlify/blobs';
import type { Context } from '@netlify/functions';

interface SyncStudentMeta {
  id: string;
  name: string;
  nameNormalized: string;
  enrollment: string;
  enrollmentNormalized: string;
  className: string;
  shift: 'manha' | 'tarde' | 'integral';
  descriptors: number[][];
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

interface SyncAttendanceRecord {
  id: string;
  studentId: string;
  studentNameSnapshot: string;
  studentEnrollmentSnapshot: string;
  studentClassSnapshot: string;
  studentShiftSnapshot: 'manha' | 'tarde' | 'integral';
  date: string;
  shift: 'manha' | 'tarde' | 'integral';
  checkedInAt: string;
  method: 'face' | 'manual';
  matchDistance?: number;
}

interface SyncSnackRecord {
  id: string;
  studentId: string;
  studentNameSnapshot: string;
  studentEnrollmentSnapshot: string;
  studentClassSnapshot: string;
  studentShiftSnapshot: 'manha' | 'tarde' | 'integral';
  date: string;
  shift: 'manha' | 'tarde' | 'integral';
  status: 'not_requested' | 'requested' | 'delivered' | 'exceptional';
  requestedAt?: string;
  deliveredAt?: string;
  deliveryMethod?: 'face' | 'manual';
  isExceptional: boolean;
  exceptionalNote?: string;
  updatedAt: string;
}

interface RealtimeStoreState {
  updatedAt: string;
  students: SyncStudentMeta[];
  attendances: SyncAttendanceRecord[];
  snacks: SyncSnackRecord[];
}

const STORE_NAME = 'escola-cantina-realtime';
const GLOBAL_KEY = 'school-live-state-v1';

const SNACK_RANK: Record<SyncSnackRecord['status'], number> = {
  not_requested: 0,
  requested: 1,
  delivered: 2,
  exceptional: 2,
};

function sanitizeStudentsLgpd(raw: unknown): SyncStudentMeta[] {
  if (!Array.isArray(raw)) return [];
  const out: SyncStudentMeta[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    if (
      typeof s.id !== 'string' ||
      typeof s.name !== 'string' ||
      typeof s.enrollment !== 'string' ||
      typeof s.className !== 'string'
    ) {
      continue;
    }
    const shift =
      s.shift === 'manha' || s.shift === 'tarde' || s.shift === 'integral'
        ? s.shift
        : 'manha';
    out.push({
      id: s.id,
      name: s.name,
      nameNormalized:
        typeof s.nameNormalized === 'string'
          ? s.nameNormalized
          : s.name.toLowerCase(),
      enrollment: s.enrollment,
      enrollmentNormalized:
        typeof s.enrollmentNormalized === 'string'
          ? s.enrollmentNormalized
          : s.enrollment.toLowerCase(),
      className: s.className,
      shift,
      // LGPD Data Minimization: NEVER store biometric descriptors or photos in cloud sync
      descriptors: [],
      active: typeof s.active === 'boolean' ? s.active : true,
      createdAt:
        typeof s.createdAt === 'string'
          ? s.createdAt
          : new Date().toISOString(),
      updatedAt:
        typeof s.updatedAt === 'string'
          ? s.updatedAt
          : new Date().toISOString(),
    });
  }
  return out;
}

function mergeStudents(
  existing: SyncStudentMeta[],
  incoming: SyncStudentMeta[],
): SyncStudentMeta[] {
  const byId = new Map<string, SyncStudentMeta>();
  for (const s of existing) {
    byId.set(s.id, s);
  }
  for (const inc of incoming) {
    const prev = byId.get(inc.id);
    if (!prev || inc.updatedAt >= prev.updatedAt) {
      byId.set(inc.id, inc);
    }
  }
  return Array.from(byId.values());
}

function mergeAttendances(
  existing: SyncAttendanceRecord[],
  incoming: SyncAttendanceRecord[],
): SyncAttendanceRecord[] {
  const byKey = new Map<string, SyncAttendanceRecord>();
  for (const a of existing) {
    byKey.set(`${a.studentId}::${a.date}::${a.shift}`, a);
  }
  for (const inc of incoming) {
    if (
      !inc ||
      typeof inc.studentId !== 'string' ||
      typeof inc.date !== 'string' ||
      typeof inc.shift !== 'string'
    ) {
      continue;
    }
    const key = `${inc.studentId}::${inc.date}::${inc.shift}`;
    const prev = byKey.get(key);
    if (!prev || inc.checkedInAt <= prev.checkedInAt) {
      byKey.set(key, inc);
    }
  }
  return Array.from(byKey.values());
}

function mergeSnacks(
  existing: SyncSnackRecord[],
  incoming: SyncSnackRecord[],
): SyncSnackRecord[] {
  const byKey = new Map<string, SyncSnackRecord>();
  for (const s of existing) {
    byKey.set(`${s.studentId}::${s.date}::${s.shift}`, s);
  }
  for (const inc of incoming) {
    if (
      !inc ||
      typeof inc.studentId !== 'string' ||
      typeof inc.date !== 'string' ||
      typeof inc.shift !== 'string'
    ) {
      continue;
    }
    const key = `${inc.studentId}::${inc.date}::${inc.shift}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, inc);
      continue;
    }
    const prevRank = SNACK_RANK[prev.status] ?? 0;
    const incRank = SNACK_RANK[inc.status] ?? 0;
    if (
      incRank > prevRank ||
      (incRank === prevRank && inc.updatedAt >= prev.updatedAt)
    ) {
      byKey.set(key, inc);
    }
  }
  return Array.from(byKey.values());
}

export default async (req: Request, _context: Context) => {
  const store = getStore({ name: STORE_NAME, consistency: 'strong' });

  if (req.method === 'GET') {
    const current = (await store.get(GLOBAL_KEY, {
      type: 'json',
      consistency: 'strong',
    })) as RealtimeStoreState | null;

    const state: RealtimeStoreState = current ?? {
      updatedAt: new Date().toISOString(),
      students: [],
      attendances: [],
      snacks: [],
    };

    return Response.json(
      {
        ok: true,
        ...state,
      },
      {
        headers: {
          'Cache-Control': 'no-cache, no-store, must-revalidate',
        },
      },
    );
  }

  if (req.method === 'POST') {
    const body = (await req.json().catch(() => null)) as {
      students?: unknown[];
      attendances?: SyncAttendanceRecord[];
      snacks?: SyncSnackRecord[];
    } | null;

    if (!body || typeof body !== 'object') {
      return Response.json(
        { ok: false, error: 'Payload inválido.' },
        { status: 400 },
      );
    }

    const current = ((await store.get(GLOBAL_KEY, {
      type: 'json',
      consistency: 'strong',
    })) as RealtimeStoreState | null) ?? {
      updatedAt: new Date().toISOString(),
      students: [],
      attendances: [],
      snacks: [],
    };

    const incomingStudents = sanitizeStudentsLgpd(body.students ?? []);
    const incomingAttendances = Array.isArray(body.attendances)
      ? body.attendances
      : [];
    const incomingSnacks = Array.isArray(body.snacks) ? body.snacks : [];

    const nextState: RealtimeStoreState = {
      updatedAt: new Date().toISOString(),
      students: mergeStudents(current.students, incomingStudents),
      attendances: mergeAttendances(current.attendances, incomingAttendances),
      snacks: mergeSnacks(current.snacks, incomingSnacks),
    };

    await store.setJSON(GLOBAL_KEY, nextState);

    return Response.json(
      {
        ok: true,
        updatedAt: nextState.updatedAt,
        counts: {
          students: nextState.students.length,
          attendances: nextState.attendances.length,
          snacks: nextState.snacks.length,
        },
      },
      {
        headers: {
          'Cache-Control': 'no-cache, no-store, must-revalidate',
        },
      },
    );
  }

  return Response.json(
    { ok: false, error: 'Método não permitido.' },
    { status: 405 },
  );
};
