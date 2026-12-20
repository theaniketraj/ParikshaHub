import { Decimal } from 'decimal.js';

export interface AnswerKeyQuestion {
  questionNumber: number;
  correctOptions: string[];
  isDropped: boolean;
}

export interface ScoreCalculationResult {
  rawMarks: string;
  correctCount: number;
  wrongCount: number;
  blankCount: number;
}

/**
 * Deterministic scoring rules:
 * - Dropped question: +1 to every candidate regardless of response
 * - Blank response (""): 0
 * - Response matches any option in correctOptions: +1
 * - Otherwise (incorrect option): -0.25
 */
export function scoreAnswerSheet(
  responses: readonly string[],
  answerKey: readonly AnswerKeyQuestion[],
): ScoreCalculationResult {
  const keyMap = new Map<number, AnswerKeyQuestion>();
  for (const q of answerKey) {
    keyMap.set(q.questionNumber, q);
  }

  let total = new Decimal(0);
  let correctCount = 0;
  let wrongCount = 0;
  let blankCount = 0;

  for (let i = 0; i < answerKey.length; i += 1) {
    const qNumber = i + 1;
    const keyItem = keyMap.get(qNumber);
    if (!keyItem) {
      throw new Error(`Missing answer key entry for question ${qNumber}`);
    }

    if (keyItem.isDropped) {
      total = total.plus(1);
      correctCount += 1;
      continue;
    }

    const response = (responses[i] ?? '').trim().toUpperCase();
    if (response === '') {
      blankCount += 1;
      continue;
    }

    const accepted = keyItem.correctOptions.map((o) => o.trim().toUpperCase());
    if (accepted.includes(response)) {
      total = total.plus(1);
      correctCount += 1;
    } else {
      total = total.minus(new Decimal('0.25'));
      wrongCount += 1;
    }
  }

  return {
    rawMarks: total.toFixed(2),
    correctCount,
    wrongCount,
    blankCount,
  };
}

export function diffAnswerKeys(
  oldKey: readonly AnswerKeyQuestion[],
  newKey: readonly AnswerKeyQuestion[],
): number[] {
  const oldMap = new Map(oldKey.map((q) => [q.questionNumber, q]));
  const changed: number[] = [];

  for (const n of newKey) {
    const o = oldMap.get(n.questionNumber);
    if (!o) {
      changed.push(n.questionNumber);
      continue;
    }
    const oldOpts = [...o.correctOptions].sort((a, b) => a.localeCompare(b)).join(',');
    const newOpts = [...n.correctOptions].sort((a, b) => a.localeCompare(b)).join(',');
    if (o.isDropped !== n.isDropped || oldOpts !== newOpts) {
      changed.push(n.questionNumber);
    }
  }

  return changed.sort((a, b) => a - b);
}
