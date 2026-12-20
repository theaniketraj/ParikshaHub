import { describe, expect, it } from 'vitest';
import { normaliseAndRankCandidates } from './normalisation-merit.js';

describe('normaliseAndRankCandidates', () => {
  it('handles shift_sd == 0 by mapping to overall_mean', () => {
    const report = normaliseAndRankCandidates([
      { candidateId: 'c1', shiftId: 's1', rawMarks: '50.00', wrongCount: 2, dateOfBirth: '1999-01-01' },
      { candidateId: 'c2', shiftId: 's1', rawMarks: '50.00', wrongCount: 1, dateOfBirth: '1999-01-01' },
      { candidateId: 'c3', shiftId: 's2', rawMarks: '70.00', wrongCount: 0, dateOfBirth: '1999-01-01' },
      { candidateId: 'c4', shiftId: 's2', rawMarks: '30.00', wrongCount: 5, dateOfBirth: '1999-01-01' },
    ]);

    // Overall mean is 50.00, so s1 candidates (shift_sd = 0) get 50.00
    const c1 = report.results.find((r) => r.candidateId === 'c1')!;
    const c2 = report.results.find((r) => r.candidateId === 'c2')!;
    expect(c1.normalisedMarks).toBe('50.00');
    expect(c2.normalisedMarks).toBe('50.00');
    // Fewer wrong answers ranks c2 ahead of c1
    expect(c2.meritRank).toBeLessThan(c1.meritRank);
  });

  it('assigns identical meritRank when marks, wrongCount, and DOB all tie', () => {
    const report = normaliseAndRankCandidates([
      { candidateId: 'c-b', shiftId: 's1', rawMarks: '80.00', wrongCount: 2, dateOfBirth: '1998-05-10' },
      { candidateId: 'c-a', shiftId: 's1', rawMarks: '80.00', wrongCount: 2, dateOfBirth: '1998-05-10' },
      { candidateId: 'c-c', shiftId: 's1', rawMarks: '60.00', wrongCount: 4, dateOfBirth: '1997-01-01' },
    ]);

    expect(report.results[0]!.candidateId).toBe('c-a');
    expect(report.results[0]!.meritRank).toBe(1);
    expect(report.results[1]!.candidateId).toBe('c-b');
    expect(report.results[1]!.meritRank).toBe(1);
    expect(report.results[2]!.candidateId).toBe('c-c');
    expect(report.results[2]!.meritRank).toBe(3);
  });
});
