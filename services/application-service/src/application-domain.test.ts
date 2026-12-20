import { describe, expect, it } from 'vitest';
import {
  STANDARD_EXAM_FEE_PAISE,
  computeExamFeeInPaise,
  validateDistinctDistrictPreferences,
} from './application-domain.js';

describe('application-domain', () => {
  it('waives fee when eligible and charges ₹500 otherwise', () => {
    expect(computeExamFeeInPaise(true)).toBe(0);
    expect(computeExamFeeInPaise(false)).toBe(STANDARD_EXAM_FEE_PAISE);
  });

  it('requires 3 distinct non-empty district preferences', () => {
    expect(validateDistinctDistrictPreferences(['DIST-A', 'DIST-B', 'DIST-C'])).toEqual([
      'DIST-A',
      'DIST-B',
      'DIST-C',
    ]);
    expect(() => validateDistinctDistrictPreferences(['DIST-A', 'DIST-A', 'DIST-C'])).toThrow();
    expect(() => validateDistinctDistrictPreferences(['DIST-A', 'DIST-B'])).toThrow();
  });
});
