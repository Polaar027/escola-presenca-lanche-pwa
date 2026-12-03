import type { StudentListFilter, StudentSearchOptions } from './contracts';
import { normalizeEnrollment, normalizeText } from './dateShift';
import type { Student } from './types';

function getNormalizedFields(student: Student): {
  nameNorm: string;
  enrollNorm: string;
  enrollTextNorm: string;
} {
  return {
    nameNorm: student.nameNormalized || normalizeText(student.name),
    enrollNorm:
      student.enrollmentNormalized || normalizeEnrollment(student.enrollment),
    enrollTextNorm: normalizeText(student.enrollment),
  };
}

/**
 * Scores how strongly a student matches a manual search query.
 * Lower scores indicate stronger matches; `Infinity` means no match.
 */
export function scoreStudentMatch(student: Student, query: string): number {
  const qText = normalizeText(query);
  const qEnroll = normalizeEnrollment(query);

  if (!qText && !qEnroll) {
    return 0;
  }

  const { nameNorm, enrollNorm, enrollTextNorm } = getNormalizedFields(student);

  if (qEnroll && enrollNorm === qEnroll) {
    return 0;
  }
  if (qEnroll && enrollNorm.startsWith(qEnroll)) {
    return 1;
  }
  if (qText && nameNorm.startsWith(qText)) {
    return 2;
  }
  if (qText && nameNorm.includes(qText)) {
    return 3;
  }
  if (qText) {
    const tokens = qText.split(' ');
    if (tokens.length > 1 && tokens.every((token) => nameNorm.includes(token))) {
      return 4;
    }
  }
  if (
    (qEnroll && enrollNorm.includes(qEnroll)) ||
    (qText && enrollTextNorm.includes(qText))
  ) {
    return 5;
  }

  return Number.POSITIVE_INFINITY;
}

export function matchesStudentQuery(student: Student, query: string): boolean {
  return Number.isFinite(scoreStudentMatch(student, query));
}

export function filterStudents(
  students: readonly Student[],
  filter?: StudentListFilter,
): Student[] {
  const normalizedClassFilter =
    filter?.className !== undefined ? normalizeText(filter.className) : '';
  const query = filter?.query ?? '';
  const hasQuery =
    normalizeText(query) !== '' || normalizeEnrollment(query) !== '';

  const filtered = students.filter((student) => {
    if (filter?.active !== undefined && student.active !== filter.active) {
      return false;
    }
    if (filter?.shift && filter.shift !== 'todos' && student.shift !== filter.shift) {
      return false;
    }
    if (
      normalizedClassFilter !== '' &&
      normalizeText(student.className) !== normalizedClassFilter
    ) {
      return false;
    }
    if (filter?.hasBiometrics !== undefined) {
      const hasBio = student.descriptors.length > 0;
      if (hasBio !== filter.hasBiometrics) {
        return false;
      }
    }
    return true;
  });

  if (!hasQuery) {
    return [...filtered].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }

  return filtered
    .map((student) => ({ student, score: scoreStudentMatch(student, query) }))
    .filter((item) => Number.isFinite(item.score))
    .sort((a, b) => {
      if (a.score !== b.score) {
        return a.score - b.score;
      }
      return a.student.name.localeCompare(b.student.name, 'pt-BR');
    })
    .map((item) => item.student);
}

export function searchStudentsList(
  students: readonly Student[],
  query: string,
  options?: StudentSearchOptions,
): Student[] {
  const activeOnly = options?.activeOnly ?? true;
  const shiftFilter = options?.shift;
  const hasQuery =
    normalizeText(query) !== '' || normalizeEnrollment(query) !== '';

  const eligible = students.filter((student) => {
    if (activeOnly && !student.active) {
      return false;
    }
    if (shiftFilter && shiftFilter !== 'todos' && student.shift !== shiftFilter) {
      return false;
    }
    return true;
  });

  const sorted = hasQuery
    ? eligible
        .map((student) => ({ student, score: scoreStudentMatch(student, query) }))
        .filter((item) => Number.isFinite(item.score))
        .sort((a, b) => {
          if (a.score !== b.score) {
            return a.score - b.score;
          }
          return a.student.name.localeCompare(b.student.name, 'pt-BR');
        })
        .map((item) => item.student)
    : [...eligible].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

  if (options?.limit !== undefined) {
    if (!Number.isFinite(options.limit) || options.limit <= 0) {
      return [];
    }
    return sorted.slice(0, Math.floor(options.limit));
  }

  return sorted;
}
