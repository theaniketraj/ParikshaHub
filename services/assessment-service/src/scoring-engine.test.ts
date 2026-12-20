import { describe, expect, it } from 'vitest';
import { diffAnswerKeys, scoreAnswerSheet, type AnswerKeyQuestion } from './scoring-engine.js';

describe('scoring-engine', () => {
  const key: AnswerKeyQuestion[] = [
    { questionNumber: 1, correctOptions: ['A'], isDropped: false },
    { questionNumber: 2, correctOptions: ['B', 'C'], isDropped: false },
    { questionNumber: 3, correctOptions: ['D'], isDropped: false },
    { questionNumber: 4, correctOptions: ['A'], isDropped: true },
  ];

  it('scores +1 correct, -0.25 wrong, 0 blank, multi-option +1, dropped +1', () => {
    const result = scoreAnswerSheet(['A', 'C', 'A', ''], key);
    // Q1: +1, Q2: +1 (multi-correct), Q3: -0.25, Q4: +1 (dropped) => 2.75
    expect(result.rawMarks).toBe('2.75');
    expect(result.correctCount).toBe(3);
    expect(result.wrongCount).toBe(1);
    expect(result.blankCount).toBe(0);
  });

  it('treats unanswered non-dropped questions as 0', () => {
    const result = scoreAnswerSheet(['', '', '', ''], key);
    // Only dropped Q4 gives +1
    expect(result.rawMarks).toBe('1.00');
    expect(result.blankCount).toBe(3);
  });

  it('identifies changed question numbers when revising an answer key', () => {
    const revised: AnswerKeyQuestion[] = [
      { questionNumber: 1, correctOptions: ['A'], isDropped: false },
      { questionNumber: 2, correctOptions: ['B', 'C'], isDropped: false },
      { questionNumber: 3, correctOptions: ['B'], isDropped: false },
      { questionNumber: 4, correctOptions: ['A'], isDropped: true },
    ];
    expect(diffAnswerKeys(key, revised)).toEqual([3]);
  });
});
