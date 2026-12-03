import {
  assertValidLocalDate,
  assertValidShiftFilter,
} from './attendanceRules';
import type {
  KitchenDashboardCounts,
  KitchenDashboardData,
  KitchenRosterRow,
} from './contracts';
import { normalizeEnrollment, normalizeText } from './dateShift';
import type {
  AttendanceRecord,
  LocalDateString,
  ShiftFilter,
  SnackRecord,
  SnackStatus,
} from './types';

function makeJoinKey(studentId: string, date: string, shift: string): string {
  return `${studentId}::${date}::${shift}`;
}

export function computeKitchenDashboard(
  date: LocalDateString,
  shiftFilter: ShiftFilter,
  attendances: readonly AttendanceRecord[],
  snacks: readonly SnackRecord[],
): KitchenDashboardData {
  const validDate = assertValidLocalDate(date);
  const validShiftFilter = assertValidShiftFilter(shiftFilter);

  const filteredAttendances = attendances.filter(
    (a) =>
      a.date === validDate &&
      (validShiftFilter === 'todos' || a.shift === validShiftFilter),
  );

  const filteredSnacks = snacks.filter(
    (s) =>
      s.date === validDate &&
      (validShiftFilter === 'todos' || s.shift === validShiftFilter),
  );

  const presentCount = filteredAttendances.length;
  const pendingCount = filteredSnacks.filter(
    (s) => s.status === 'requested',
  ).length;
  const deliveredNormalCount = filteredSnacks.filter(
    (s) => s.status === 'delivered',
  ).length;
  const deliveredExceptionalCount = filteredSnacks.filter(
    (s) => s.status === 'exceptional',
  ).length;
  const deliveredTotalCount = deliveredNormalCount + deliveredExceptionalCount;
  const requestedForecastCount = pendingCount + deliveredNormalCount;

  const counts: KitchenDashboardCounts = {
    presentCount,
    requestedForecastCount,
    deliveredNormalCount,
    deliveredExceptionalCount,
    deliveredTotalCount,
    pendingCount,
  };

  const paired = new Map<
    string,
    { attendance?: AttendanceRecord; snack?: SnackRecord }
  >();

  for (const att of filteredAttendances) {
    const key = makeJoinKey(att.studentId, att.date, att.shift);
    const entry = paired.get(key) ?? {};
    entry.attendance = att;
    paired.set(key, entry);
  }

  for (const snack of filteredSnacks) {
    const key = makeJoinKey(snack.studentId, snack.date, snack.shift);
    const entry = paired.get(key) ?? {};
    entry.snack = snack;
    paired.set(key, entry);
  }

  const rows: KitchenRosterRow[] = [];

  for (const { attendance, snack } of paired.values()) {
    const source = attendance ?? snack;
    if (!source) {
      continue;
    }

    const row: KitchenRosterRow = {
      studentId: source.studentId,
      studentName: source.studentNameSnapshot,
      enrollment: source.studentEnrollmentSnapshot,
      className: source.studentClassSnapshot,
      studentShift: source.studentShiftSnapshot,
      effectiveShift: source.shift,
      date: source.date,
      present: Boolean(attendance),
      snackStatus: snack?.status ?? 'not_requested',
      isExceptional: snack?.isExceptional ?? false,
    };

    if (attendance) {
      row.checkedInAt = attendance.checkedInAt;
      row.attendanceMethod = attendance.method;
    }
    if (snack?.requestedAt !== undefined) {
      row.requestedAt = snack.requestedAt;
    }
    if (snack?.deliveredAt !== undefined) {
      row.deliveredAt = snack.deliveredAt;
    }
    if (snack?.deliveryMethod !== undefined) {
      row.deliveryMethod = snack.deliveryMethod;
    }
    if (snack?.exceptionalNote !== undefined) {
      row.exceptionalNote = snack.exceptionalNote;
    }

    rows.push(row);
  }

  rows.sort((a, b) => {
    const timeA = a.deliveredAt ?? a.checkedInAt ?? a.requestedAt ?? '';
    const timeB = b.deliveredAt ?? b.checkedInAt ?? b.requestedAt ?? '';
    if (timeA !== timeB) {
      return timeB.localeCompare(timeA);
    }
    return a.studentName.localeCompare(b.studentName, 'pt-BR');
  });

  return {
    date: validDate,
    shiftFilter: validShiftFilter,
    counts,
    rows,
  };
}

export function filterKitchenRosterRows(
  rows: readonly KitchenRosterRow[],
  filter?: { query?: string; snackStatus?: SnackStatus | 'todos' },
): KitchenRosterRow[] {
  const statusFilter = filter?.snackStatus;
  const query = filter?.query ?? '';
  const qText = normalizeText(query);
  const qEnroll = normalizeEnrollment(query);

  return rows.filter((row) => {
    if (
      statusFilter &&
      statusFilter !== 'todos' &&
      row.snackStatus !== statusFilter
    ) {
      return false;
    }

    if (qText !== '' || qEnroll !== '') {
      const nameMatch = qText !== '' && normalizeText(row.studentName).includes(qText);
      const classMatch = qText !== '' && normalizeText(row.className).includes(qText);
      const enrollMatch =
        (qEnroll !== '' &&
          normalizeEnrollment(row.enrollment).includes(qEnroll)) ||
        (qText !== '' && normalizeText(row.enrollment).includes(qText));
      return nameMatch || classMatch || enrollMatch;
    }

    return true;
  });
}
