import { describe, expect, it } from 'vitest';
import {
  FACE_DESCRIPTOR_LENGTH,
  euclideanDistance,
  isValidDescriptor,
  matchFaceDescriptor,
} from '../domain/faceMatching';
import type { Student } from '../domain/types';

function makeDescriptor(
  baseValue = 0,
  overrides: Record<number, number> = {},
  length = FACE_DESCRIPTOR_LENGTH,
): number[] {
  const vec = new Array<number>(length).fill(baseValue);
  for (const [idxStr, val] of Object.entries(overrides)) {
    const idx = Number(idxStr);
    if (idx >= 0 && idx < length) {
      vec[idx] = val;
    }
  }
  return vec;
}

function makeStudent(
  overrides: Partial<Student> & Pick<Student, 'id'>,
): Student {
  const now = '2026-11-18T00:00:00.000Z';
  const name = overrides.name ?? `Aluno ${overrides.id}`;
  const enrollment = overrides.enrollment ?? `MAT-${overrides.id}`;
  return {
    id: overrides.id,
    name,
    nameNormalized: overrides.nameNormalized ?? name.toLowerCase(),
    enrollment,
    enrollmentNormalized:
      overrides.enrollmentNormalized ?? enrollment.toLowerCase(),
    className: overrides.className ?? '3A',
    shift: overrides.shift ?? 'manha',
    descriptors: overrides.descriptors ?? [makeDescriptor(0)],
    photoDataUrl: overrides.photoDataUrl,
    active: overrides.active ?? true,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
  };
}

describe('isValidDescriptor', () => {
  it('accepts valid 128-d finite number arrays', () => {
    expect(isValidDescriptor(makeDescriptor(0.125))).toBe(true);
    expect(isValidDescriptor(makeDescriptor(-0.5, { 127: 0.99 }))).toBe(true);
  });

  it('rejects Float32Array, non-arrays, empty, wrong lengths, and non-finite entries without throwing', () => {
    expect(isValidDescriptor(new Float32Array(128))).toBe(false);
    expect(isValidDescriptor(null)).toBe(false);
    expect(isValidDescriptor(undefined)).toBe(false);
    expect(isValidDescriptor('descriptor')).toBe(false);
    expect(isValidDescriptor([])).toBe(false);
    expect(isValidDescriptor(makeDescriptor(0, {}, 127))).toBe(false);
    expect(isValidDescriptor(makeDescriptor(0, {}, 129))).toBe(false);

    const withNaN = makeDescriptor(0, { 10: Number.NaN });
    const withInf = makeDescriptor(0, { 20: Number.POSITIVE_INFINITY });
    const withNegInf = makeDescriptor(0, { 30: Number.NEGATIVE_INFINITY });
    const withString = makeDescriptor(0) as unknown[];
    withString[40] = '0.5';

    expect(isValidDescriptor(withNaN)).toBe(false);
    expect(isValidDescriptor(withInf)).toBe(false);
    expect(isValidDescriptor(withNegInf)).toBe(false);
    expect(isValidDescriptor(withString)).toBe(false);
  });

  it('supports custom expectedLength including 0 for non-empty check', () => {
    expect(isValidDescriptor([1, 2, 3], 3)).toBe(true);
    expect(isValidDescriptor([1, 2], 3)).toBe(false);
    expect(isValidDescriptor([1, 2], 0)).toBe(true);
    expect(isValidDescriptor([], 0)).toBe(false);
    expect(isValidDescriptor([1], -1)).toBe(false);
  });
});

describe('euclideanDistance', () => {
  it('returns exact 0 for identical 128-d vectors', () => {
    const vec = makeDescriptor(0.25, { 0: 1, 127: -1 });
    const dist = euclideanDistance(vec, [...vec]);
    expect(Object.is(dist, 0)).toBe(true);
  });

  it('computes exact Pythagorean distances on 128-d and arbitrary-d vectors', () => {
    const a128 = makeDescriptor(0);
    const b128 = makeDescriptor(0, { 0: 3, 1: 4 });
    expect(euclideanDistance(a128, b128)).toBe(5);

    const c128 = makeDescriptor(0, { 0: 0.3, 1: 0.4 });
    expect(euclideanDistance(a128, c128)).toBeCloseTo(0.5, 10);

    expect(euclideanDistance([1], [4])).toBe(3);
    expect(euclideanDistance([1, 2, 3], [4, 6, 3])).toBe(5);
    expect(euclideanDistance([1, 2, 3], [4, 6, 8])).toBe(
      euclideanDistance([4, 6, 8], [1, 2, 3]),
    );
  });

  it('throws TypeError for non-array arguments', () => {
    expect(() =>
      euclideanDistance(null as unknown as number[], [1]),
    ).toThrow(TypeError);
    expect(() =>
      euclideanDistance([1], undefined as unknown as number[]),
    ).toThrow(TypeError);
  });

  it('throws RangeError for empty, mismatched-length, or non-finite vectors', () => {
    expect(() => euclideanDistance([], [])).toThrow(RangeError);
    expect(() => euclideanDistance([], [1])).toThrow(RangeError);
    expect(() => euclideanDistance([1], [])).toThrow(RangeError);
    expect(() => euclideanDistance([1, 2], [1, 2, 3])).toThrow(RangeError);
    expect(() => euclideanDistance([Number.NaN], [0])).toThrow(RangeError);
    expect(() => euclideanDistance([0], [Number.POSITIVE_INFINITY])).toThrow(
      RangeError,
    );
    expect(() => euclideanDistance([Number.NEGATIVE_INFINITY], [0])).toThrow(
      RangeError,
    );
    expect(() =>
      euclideanDistance(['1' as unknown as number], [0]),
    ).toThrow(RangeError);
  });
});

describe('matchFaceDescriptor (Acceptance Criterion a)', () => {
  it('matches exact and noisy 128-d probes within default 0.55 threshold', () => {
    const student = makeStudent({
      id: 'stu-ana',
      name: 'Ana Clara',
      descriptors: [makeDescriptor(0)],
    });

    const exactResult = matchFaceDescriptor(
      makeDescriptor(0),
      [student],
      0.55,
    );
    expect(exactResult).toEqual({
      matched: true,
      student,
      distance: 0,
      threshold: 0.55,
      reason: 'matched',
    });

    const noisyProbe = makeDescriptor(0, { 0: 0.4 });
    const noisyResult = matchFaceDescriptor(noisyProbe, [student], 0.55);
    expect(noisyResult.matched).toBe(true);
    expect(noisyResult.reason).toBe('matched');
    expect(noisyResult.student?.id).toBe('stu-ana');
    expect(noisyResult.distance).toBeCloseTo(0.4, 10);
  });

  it('treats exact boundary distance === threshold as a match and > threshold as below_threshold', () => {
    const student = makeStudent({
      id: 'stu-boundary',
      descriptors: [makeDescriptor(0)],
    });

    const exactBoundaryProbe = makeDescriptor(0, { 0: 0.5 });
    const atBoundary = matchFaceDescriptor(
      exactBoundaryProbe,
      [student],
      0.5,
    );
    expect(atBoundary.matched).toBe(true);
    expect(atBoundary.reason).toBe('matched');
    expect(atBoundary.student?.id).toBe('stu-boundary');
    expect(atBoundary.distance).toBe(0.5);

    const justOutsideProbe = makeDescriptor(0, { 0: 0.5 + 1e-6 });
    const outside = matchFaceDescriptor(justOutsideProbe, [student], 0.5);
    expect(outside.matched).toBe(false);
    expect(outside.reason).toBe('below_threshold');
    expect(outside.student).toBeNull();
    expect(outside.distance).toBeCloseTo(0.5 + 1e-6, 10);
  });

  it('handles threshold === 0 strictly for identical vectors only', () => {
    const student = makeStudent({
      id: 'stu-zero',
      descriptors: [makeDescriptor(0.1)],
    });

    const exact = matchFaceDescriptor(makeDescriptor(0.1), [student], 0);
    expect(exact.matched).toBe(true);
    expect(exact.distance).toBe(0);
    expect(exact.reason).toBe('matched');

    const slightDiff = matchFaceDescriptor(
      makeDescriptor(0.1, { 0: 0.1 + 1e-6 }),
      [student],
      0,
    );
    expect(slightDiff.matched).toBe(false);
    expect(slightDiff.student).toBeNull();
    expect(slightDiff.reason).toBe('below_threshold');
  });

  it('uses minimum distance across multiple enrolled descriptors per student', () => {
    const student = makeStudent({
      id: 'stu-multi',
      descriptors: [
        makeDescriptor(0, { 0: 2.0 }),
        makeDescriptor(0, { 0: 0.25 }),
        makeDescriptor(0, { 0: 1.5 }),
      ],
    });

    const result = matchFaceDescriptor(makeDescriptor(0), [student], 0.55);
    expect(result.matched).toBe(true);
    expect(result.distance).toBe(0.25);
    expect(result.reason).toBe('matched');
  });

  it('selects globally closest active student among multiple candidates', () => {
    const stuFar = makeStudent({
      id: 'stu-1',
      descriptors: [makeDescriptor(0, { 0: 0.45 })],
    });
    const stuClosest = makeStudent({
      id: 'stu-2',
      descriptors: [makeDescriptor(0, { 0: 0.15 })],
    });
    const stuMid = makeStudent({
      id: 'stu-3',
      descriptors: [makeDescriptor(0, { 0: 0.3 })],
    });

    const result = matchFaceDescriptor(
      makeDescriptor(0),
      [stuFar, stuClosest, stuMid],
      0.55,
    );
    expect(result.matched).toBe(true);
    expect(result.student?.id).toBe('stu-2');
    expect(result.distance).toBe(0.15);
  });

  it('breaks equal-distance ties deterministically by student.id regardless of roster order', () => {
    const stuA = makeStudent({
      id: 'stu-a',
      descriptors: [makeDescriptor(0, { 0: 0.25 })],
    });
    const stuB = makeStudent({
      id: 'stu-b',
      descriptors: [makeDescriptor(0, { 1: 0.25 })],
    });

    const resAB = matchFaceDescriptor(
      makeDescriptor(0),
      [stuA, stuB],
      0.55,
    );
    const resBA = matchFaceDescriptor(
      makeDescriptor(0),
      [stuB, stuA],
      0.55,
    );

    expect(resAB.matched).toBe(true);
    expect(resAB.student?.id).toBe('stu-a');
    expect(resBA.matched).toBe(true);
    expect(resBA.student?.id).toBe('stu-a');
  });

  it('ignores inactive students even if closer than active students', () => {
    const inactiveCloser = makeStudent({
      id: 'stu-inactive',
      active: false,
      descriptors: [makeDescriptor(0)],
    });
    const activeFurther = makeStudent({
      id: 'stu-active',
      active: true,
      descriptors: [makeDescriptor(0, { 0: 0.35 })],
    });

    const result = matchFaceDescriptor(
      makeDescriptor(0),
      [inactiveCloser, activeFurther],
      0.55,
    );
    expect(result.matched).toBe(true);
    expect(result.student?.id).toBe('stu-active');
    expect(result.distance).toBe(0.35);
  });

  it('returns no_enrolled_students for empty roster, all inactive, or zero descriptors', () => {
    expect(matchFaceDescriptor(makeDescriptor(0), [], 0.55)).toEqual({
      matched: false,
      student: null,
      distance: null,
      threshold: 0.55,
      reason: 'no_enrolled_students',
    });

    const inactive = makeStudent({ id: 'stu-1', active: false });
    const noDescriptors = makeStudent({ id: 'stu-2', descriptors: [] });
    expect(
      matchFaceDescriptor(makeDescriptor(0), [inactive, noDescriptors], 0.55),
    ).toEqual({
      matched: false,
      student: null,
      distance: null,
      threshold: 0.55,
      reason: 'no_enrolled_students',
    });
  });

  it('skips malformed stored descriptors while still matching valid descriptors', () => {
    const resilientStudent = makeStudent({
      id: 'stu-resilient',
      descriptors: [
        makeDescriptor(0, { 0: Number.NaN }),
        [1, 2, 3],
        makeDescriptor(0, { 0: 0.2 }),
      ],
    });

    const matched = matchFaceDescriptor(
      makeDescriptor(0),
      [resilientStudent],
      0.55,
    );
    expect(matched.matched).toBe(true);
    expect(matched.student?.id).toBe('stu-resilient');
    expect(matched.distance).toBe(0.2);

    const onlyMalformed = makeStudent({
      id: 'stu-bad',
      descriptors: [[1, 2, 3], makeDescriptor(0, { 5: Number.POSITIVE_INFINITY })],
    });
    expect(
      matchFaceDescriptor(makeDescriptor(0), [onlyMalformed], 0.55),
    ).toEqual({
      matched: false,
      student: null,
      distance: null,
      threshold: 0.55,
      reason: 'no_enrolled_students',
    });
  });

  it('returns invalid_probe for malformed probes even when roster is empty', () => {
    const invalidProbes: unknown[] = [
      [],
      [1, 2, 3],
      makeDescriptor(0, {}, 127),
      makeDescriptor(0, {}, 129),
      makeDescriptor(0, { 0: Number.NaN }),
      makeDescriptor(0, { 0: Number.POSITIVE_INFINITY }),
      makeDescriptor(0, { 0: Number.NEGATIVE_INFINITY }),
      null,
      new Float32Array(128),
    ];

    for (const probe of invalidProbes) {
      expect(
        matchFaceDescriptor(probe as number[], [], 0.55),
      ).toEqual({
        matched: false,
        student: null,
        distance: null,
        threshold: 0.55,
        reason: 'invalid_probe',
      });
    }
  });

  it('throws RangeError for invalid thresholds and TypeError for non-array students', () => {
    const validProbe = makeDescriptor(0);
    expect(() => matchFaceDescriptor(validProbe, [], Number.NaN)).toThrow(
      RangeError,
    );
    expect(() =>
      matchFaceDescriptor(validProbe, [], Number.POSITIVE_INFINITY),
    ).toThrow(RangeError);
    expect(() => matchFaceDescriptor(validProbe, [], -0.01)).toThrow(
      RangeError,
    );
    expect(() =>
      matchFaceDescriptor(validProbe, null as unknown as Student[], 0.55),
    ).toThrow(TypeError);
  });
});
