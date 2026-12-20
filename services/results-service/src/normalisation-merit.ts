import { Decimal } from 'decimal.js';

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

export interface CandidateScoreInput {
  candidateId: string;
  shiftId: string;
  rawMarks: string;
  wrongCount: number;
  dateOfBirth: string; // YYYY-MM-DD
}

export interface NormalisedCandidateResult extends CandidateScoreInput {
  normalisedMarks: string;
  meritRank: number;
}

export interface ShiftStats {
  shiftId: string;
  count: number;
  mean: string;
  stdDev: string;
}

export interface NormalisationReport {
  overallMean: string;
  overallStdDev: string;
  shiftStats: ShiftStats[];
  results: NormalisedCandidateResult[];
}

function computeMeanAndPopStdDev(values: readonly Decimal[]): { mean: Decimal; stdDev: Decimal } {
  if (values.length === 0) {
    return { mean: new Decimal(0), stdDev: new Decimal(0) };
  }
  const n = new Decimal(values.length);
  let sum = new Decimal(0);
  for (const v of values) {
    sum = sum.plus(v);
  }
  const mean = sum.div(n);

  let sqDiffSum = new Decimal(0);
  for (const v of values) {
    const diff = v.minus(mean);
    sqDiffSum = sqDiffSum.plus(diff.times(diff));
  }
  const stdDev = sqDiffSum.div(n).sqrt();
  return { mean, stdDev };
}

export function normaliseAndRankCandidates(
  inputs: readonly CandidateScoreInput[],
): NormalisationReport {
  if (inputs.length === 0) {
    return {
      overallMean: '0.00',
      overallStdDev: '0.00',
      shiftStats: [],
      results: [],
    };
  }

  const allValues = inputs.map((i) => new Decimal(i.rawMarks));
  const overall = computeMeanAndPopStdDev(allValues);

  const byShift = new Map<string, CandidateScoreInput[]>();
  for (const item of inputs) {
    let list = byShift.get(item.shiftId);
    if (!list) {
      list = [];
      byShift.set(item.shiftId, list);
    }
    list.push(item);
  }

  const shiftStatsMap = new Map<string, { mean: Decimal; stdDev: Decimal }>();
  const shiftStats: ShiftStats[] = [];

  for (const [shiftId, items] of Array.from(byShift.entries()).sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  )) {
    const stats = computeMeanAndPopStdDev(items.map((i) => new Decimal(i.rawMarks)));
    shiftStatsMap.set(shiftId, stats);
    shiftStats.push({
      shiftId,
      count: items.length,
      mean: stats.mean.toFixed(6),
      stdDev: stats.stdDev.toFixed(6),
    });
  }

  const normalisedItems = inputs.map((item) => {
    const raw = new Decimal(item.rawMarks);
    const shift = shiftStatsMap.get(item.shiftId)!;

    let normalised: Decimal;
    if (shift.stdDev.isZero()) {
      normalised = overall.mean;
    } else {
      normalised = raw
        .minus(shift.mean)
        .div(shift.stdDev)
        .times(overall.stdDev)
        .plus(overall.mean);
    }

    return {
      ...item,
      normalisedDecimal: normalised.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
    };
  });

  // Sort deterministically:
  // 1. Higher normalised marks
  // 2. Fewer wrong answers
  // 3. Earlier date of birth (YYYY-MM-DD ASC)
  // 4. candidateId ASC (display tie-breaker only, does not break merit rank)
  normalisedItems.sort((a, b) => {
    const cmpMarks = b.normalisedDecimal.comparedTo(a.normalisedDecimal);
    if (cmpMarks !== 0) return cmpMarks;
    if (a.wrongCount !== b.wrongCount) return a.wrongCount - b.wrongCount;
    if (a.dateOfBirth !== b.dateOfBirth) return a.dateOfBirth < b.dateOfBirth ? -1 : 1;
    return a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0;
  });

  const results: NormalisedCandidateResult[] = [];
  let currentRank = 1;

  for (let i = 0; i < normalisedItems.length; i += 1) {
    const item = normalisedItems[i]!;
    if (i > 0) {
      const prev = normalisedItems[i - 1]!;
      const isTied =
        item.normalisedDecimal.equals(prev.normalisedDecimal) &&
        item.wrongCount === prev.wrongCount &&
        item.dateOfBirth === prev.dateOfBirth;
      if (!isTied) {
        currentRank = i + 1;
      }
    }

    results.push({
      candidateId: item.candidateId,
      shiftId: item.shiftId,
      rawMarks: item.rawMarks,
      wrongCount: item.wrongCount,
      dateOfBirth: item.dateOfBirth,
      normalisedMarks: item.normalisedDecimal.toFixed(2),
      meritRank: currentRank,
    });
  }

  return {
    overallMean: overall.mean.toFixed(6),
    overallStdDev: overall.stdDev.toFixed(6),
    shiftStats,
    results,
  };
}
