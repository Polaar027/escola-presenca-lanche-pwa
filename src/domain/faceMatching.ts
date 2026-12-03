import type { FaceMatchResult } from './contracts';
import type { Student } from './types';

export const FACE_DESCRIPTOR_LENGTH = 128;

/**
 * Validates that an unknown value is a plain array of finite numbers
 * matching the expected descriptor length (defaults to 128).
 * Never throws; returns false for typed arrays (e.g. Float32Array),
 * non-arrays, wrong lengths, or NaN/Infinity/non-number elements.
 */
export function isValidDescriptor(
  descriptor: unknown,
  expectedLength: number = FACE_DESCRIPTOR_LENGTH,
): descriptor is number[] {
  if (!Array.isArray(descriptor)) {
    return false;
  }

  if (!Number.isInteger(expectedLength) || expectedLength < 0) {
    return false;
  }

  if (expectedLength > 0) {
    if (descriptor.length !== expectedLength) {
      return false;
    }
  } else if (descriptor.length === 0) {
    return false;
  }

  for (let i = 0; i < descriptor.length; i += 1) {
    if (!Number.isFinite(descriptor[i])) {
      return false;
    }
  }

  return true;
}

/**
 * Computes the Euclidean (L2) distance between two equal-length non-empty
 * arrays of finite numbers.
 */
export function euclideanDistance(
  a: readonly number[],
  b: readonly number[],
): number {
  if (!Array.isArray(a) || !Array.isArray(b)) {
    throw new TypeError('Os vetores faciais devem ser arrays.');
  }

  if (a.length === 0 || b.length === 0 || a.length !== b.length) {
    throw new RangeError(
      'Os vetores faciais devem ser não vazios e possuir o mesmo tamanho.',
    );
  }

  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    const va = a[i];
    const vb = b[i];
    if (!Number.isFinite(va) || !Number.isFinite(vb)) {
      throw new RangeError(
        'Os vetores faciais devem conter apenas números finitos.',
      );
    }
    const diff = va - vb;
    sum += diff * diff;
  }

  return Math.sqrt(sum);
}

/**
 * Matches a 128-d probe descriptor against active students' enrolled 128-d
 * descriptors using minimum Euclidean distance per student and deterministic
 * tie-breaking by student.id (UTF-16 code-unit order).
 */
export function matchFaceDescriptor(
  probe: readonly number[],
  students: readonly Student[],
  threshold: number,
): FaceMatchResult {
  if (!Number.isFinite(threshold) || threshold < 0) {
    throw new RangeError(
      'O limiar de correspondência facial deve ser um número finito não negativo.',
    );
  }

  if (!Array.isArray(students)) {
    throw new TypeError('A lista de alunos deve ser um array.');
  }

  if (!isValidDescriptor(probe, FACE_DESCRIPTOR_LENGTH)) {
    return {
      matched: false,
      student: null,
      distance: null,
      threshold,
      reason: 'invalid_probe',
    };
  }

  let bestStudent: Student | null = null;
  let bestDistance = Infinity;

  for (let i = 0; i < students.length; i += 1) {
    const student = students[i];
    if (
      !student ||
      !student.active ||
      !Array.isArray(student.descriptors) ||
      student.descriptors.length === 0
    ) {
      continue;
    }

    let studentMinDistance = Infinity;
    for (let j = 0; j < student.descriptors.length; j += 1) {
      const candidate = student.descriptors[j];
      if (!isValidDescriptor(candidate, FACE_DESCRIPTOR_LENGTH)) {
        continue;
      }

      const dist = euclideanDistance(probe, candidate);
      if (dist < studentMinDistance) {
        studentMinDistance = dist;
      }
    }

    if (!Number.isFinite(studentMinDistance)) {
      continue;
    }

    if (
      bestStudent === null ||
      studentMinDistance < bestDistance ||
      (studentMinDistance === bestDistance && student.id < bestStudent.id)
    ) {
      bestDistance = studentMinDistance;
      bestStudent = student;
    }
  }

  if (bestStudent === null) {
    return {
      matched: false,
      student: null,
      distance: null,
      threshold,
      reason: 'no_enrolled_students',
    };
  }

  if (bestDistance <= threshold) {
    return {
      matched: true,
      student: bestStudent,
      distance: bestDistance,
      threshold,
      reason: 'matched',
    };
  }

  return {
    matched: false,
    student: null,
    distance: bestDistance,
    threshold,
    reason: 'below_threshold',
  };
}
