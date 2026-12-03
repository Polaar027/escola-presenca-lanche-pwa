import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getLocalDateString,
  normalizeEnrollment,
  normalizeText,
  resolveEffectiveShift,
} from '../domain/dateShift';

describe('getLocalDateString', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns local calendar date at 23:30 without calling toISOString (UTC-3 safe)', () => {
    const lateEvening = new Date(2026, 10, 17, 23, 30, 0);
    const toIsoSpy = vi
      .spyOn(lateEvening, 'toISOString')
      .mockReturnValue('2026-11-18T02:30:00.000Z');

    expect(getLocalDateString(lateEvening)).toBe('2026-11-17');
    expect(toIsoSpy).not.toHaveBeenCalled();
  });

  it('zero-pads single-digit month and day', () => {
    const earlyJan = new Date(2026, 0, 5, 0, 5, 0);
    expect(getLocalDateString(earlyJan)).toBe('2026-01-05');
  });

  it('throws RangeError for invalid Date instances', () => {
    expect(() => getLocalDateString(new Date('invalid'))).toThrow(RangeError);
  });
});

describe('normalizeText & normalizeEnrollment', () => {
  it('strips accents, lowercases, trims, and collapses internal whitespace', () => {
    expect(normalizeText('José Antônio')).toBe('jose antonio');
    expect(normalizeText('María Eduarda')).toBe('maria eduarda');
    expect(normalizeText('São Paulo')).toBe('sao paulo');
    expect(normalizeText('  JOÃO   Pedro \n  da\tSILVA  ')).toBe(
      'joao pedro da silva',
    );
    expect(normalizeText('   ')).toBe('');
  });

  it('normalizes enrollment with trim, internal whitespace collapse, and lowercase', () => {
    expect(normalizeEnrollment('  2026-MAT-001  ')).toBe('2026-mat-001');
    expect(normalizeEnrollment('ABC123')).toBe('abc123');
    expect(normalizeEnrollment('  2026\t  MAT\n  001  ')).toBe('2026 mat 001');
    expect(normalizeEnrollment('   ')).toBe('');
  });

  it('strips zero-width format characters in normalizeText and normalizeEnrollment', () => {
    expect(normalizeText('Jo\u200Bão\u200C\u200D\u2060\uFEFF')).toBe('joao');
    expect(normalizeText('\u200B\u200C\u200D\u2060\uFEFF')).toBe('');
    expect(normalizeText('  \u200B Maria \u2060 Clara \uFEFF  ')).toBe(
      'maria clara',
    );
    expect(
      normalizeEnrollment('2026\u200B-MAT\u200C\u200D\u2060\uFEFF\t 001'),
    ).toBe('2026-mat 001');
    expect(normalizeEnrollment(' \u200B\t\uFEFF ')).toBe('');
  });
});

describe('resolveEffectiveShift', () => {
  it('resolves auto mode to student shift with no warning or integral flex', () => {
    expect(resolveEffectiveShift('manha', 'auto')).toEqual({
      effectiveShift: 'manha',
      isIntegralFlex: false,
    });
    expect(resolveEffectiveShift('tarde', 'auto')).toEqual({
      effectiveShift: 'tarde',
      isIntegralFlex: false,
    });
    expect(resolveEffectiveShift('integral', 'auto')).toEqual({
      effectiveShift: 'integral',
      isIntegralFlex: false,
    });
  });

  it('resolves exact matching explicit mode with no warning', () => {
    expect(resolveEffectiveShift('manha', 'manha')).toEqual({
      effectiveShift: 'manha',
      isIntegralFlex: false,
    });
    expect(resolveEffectiveShift('tarde', 'tarde')).toEqual({
      effectiveShift: 'tarde',
      isIntegralFlex: false,
    });
    expect(resolveEffectiveShift('integral', 'integral')).toEqual({
      effectiveShift: 'integral',
      isIntegralFlex: false,
    });
  });

  it('allows integral students in manha and tarde without warning (isIntegralFlex: true)', () => {
    expect(resolveEffectiveShift('integral', 'manha')).toEqual({
      effectiveShift: 'manha',
      isIntegralFlex: true,
    });
    expect(resolveEffectiveShift('integral', 'tarde')).toEqual({
      effectiveShift: 'tarde',
      isIntegralFlex: true,
    });
  });

  it('produces pt-BR crossShiftWarning on non-integral cross-shift mismatches', () => {
    const manhaInTarde = resolveEffectiveShift('manha', 'tarde');
    expect(manhaInTarde.effectiveShift).toBe('tarde');
    expect(manhaInTarde.isIntegralFlex).toBe(false);
    expect(manhaInTarde.crossShiftWarning).toContain('Manhã');
    expect(manhaInTarde.crossShiftWarning).toContain('Tarde');

    const tardeInManha = resolveEffectiveShift('tarde', 'manha');
    expect(tardeInManha.effectiveShift).toBe('manha');
    expect(tardeInManha.isIntegralFlex).toBe(false);
    expect(tardeInManha.crossShiftWarning).toContain('Tarde');
    expect(tardeInManha.crossShiftWarning).toContain('Manhã');

    const manhaInIntegral = resolveEffectiveShift('manha', 'integral');
    expect(manhaInIntegral.effectiveShift).toBe('integral');
    expect(manhaInIntegral.isIntegralFlex).toBe(false);
    expect(manhaInIntegral.crossShiftWarning).toContain('Integral');

    const tardeInIntegral = resolveEffectiveShift('tarde', 'integral');
    expect(tardeInIntegral.effectiveShift).toBe('integral');
    expect(tardeInIntegral.isIntegralFlex).toBe(false);
    expect(tardeInIntegral.crossShiftWarning).toContain('Integral');
  });
});
