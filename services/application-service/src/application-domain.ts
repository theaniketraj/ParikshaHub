import { BusinessRuleError, ValidationError } from '@parikshahub/shared-types';

export const STANDARD_EXAM_FEE_PAISE = 50_000; // ₹500

export function computeExamFeeInPaise(feeWaiverEligible: boolean): number {
  return feeWaiverEligible ? 0 : STANDARD_EXAM_FEE_PAISE;
}

export function validateDistinctDistrictPreferences(preferences: string[]): [string, string, string] {
  if (preferences.length !== 3) {
    throw new ValidationError('Exactly 3 district preferences are required');
  }
  const trimmed = preferences.map((p) => p.trim());
  if (trimmed.some((p) => p.length === 0)) {
    throw new ValidationError('District preferences cannot be empty');
  }
  const unique = new Set(trimmed);
  if (unique.size !== 3) {
    throw new BusinessRuleError('All 3 district preferences must be distinct');
  }
  return [trimmed[0]!, trimmed[1]!, trimmed[2]!];
}

export function generateApplicationNumber(sequenceHint: number, year = 2026): string {
  const padded = String(sequenceHint).padStart(7, '0');
  return `PH-${year}-${padded}`;
}
