import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createSeededRng } from '@parikshahub/testing';
import {
  allocateCandidatesDeterministically,
  type AllocationCandidateInput,
  type AllocationSlotInput,
} from './allocation-engine.js';

describe('allocateCandidatesDeterministically', () => {
  it('enforces capacity, accessibility, preference order, and determinism', () => {
    const slots: AllocationSlotInput[] = [
      {
        centreShiftId: 'cs-1',
        centreId: 'c-1',
        centreCode: 'C001',
        districtCode: 'D1',
        shiftCode: 'S1',
        hasGroundFloor: false,
        supportsScribe: false,
        remainingCapacity: 1,
        nextSeatSequenceStart: 0,
      },
      {
        centreShiftId: 'cs-2',
        centreId: 'c-2',
        centreCode: 'C002',
        districtCode: 'D1',
        shiftCode: 'S1',
        hasGroundFloor: true,
        supportsScribe: true,
        remainingCapacity: 1,
        nextSeatSequenceStart: 0,
      },
    ];

    const candidates: AllocationCandidateInput[] = [
      {
        candidateId: 'cand-b',
        applicationId: 'app-b',
        appliedAtMs: 1000,
        districtPreferences: ['D1', 'D2', 'D3'],
        requiresGroundFloor: true,
        requiresScribe: false,
      },
      {
        candidateId: 'cand-a',
        applicationId: 'app-a',
        appliedAtMs: 2000,
        districtPreferences: ['D1', 'D2', 'D3'],
        requiresGroundFloor: false,
        requiresScribe: false,
      },
    ];

    const run1 = allocateCandidatesDeterministically(candidates, slots);
    const run2 = allocateCandidatesDeterministically([...candidates].reverse(), [...slots].reverse());

    expect(run1.assignments).toEqual(run2.assignments);
    expect(run1.assignments).toEqual([
      {
        candidateId: 'cand-b',
        applicationId: 'app-b',
        centreShiftId: 'cs-2',
        centreId: 'c-2',
        seatNumber: 'C002-S1-0001',
      },
      {
        candidateId: 'cand-a',
        applicationId: 'app-a',
        centreShiftId: 'cs-1',
        centreId: 'c-1',
        seatNumber: 'C001-S1-0001',
      },
    ]);
  });

  it('satisfies capacity, uniqueness, accessibility, and determinism invariants under fast-check', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            idNum: fc.integer({ min: 1, max: 10_000 }),
            appliedAtMs: fc.integer({ min: 1, max: 5000 }),
            pref1: fc.constantFrom('D1', 'D2', 'D3'),
            pref2: fc.constantFrom('D1', 'D2', 'D3'),
            pref3: fc.constantFrom('D1', 'D2', 'D3'),
            requiresGroundFloor: fc.boolean(),
            requiresScribe: fc.boolean(),
          }),
          { minLength: 1, maxLength: 50 },
        ),
        fc.array(
          fc.record({
            idNum: fc.integer({ min: 1, max: 100 }),
            districtCode: fc.constantFrom('D1', 'D2', 'D3'),
            hasGroundFloor: fc.boolean(),
            supportsScribe: fc.boolean(),
            remainingCapacity: fc.integer({ min: 0, max: 10 }),
          }),
          { minLength: 1, maxLength: 15 },
        ),
        (rawCandidates, rawSlots) => {
          const candidates: AllocationCandidateInput[] = rawCandidates.map((c, idx) => ({
            candidateId: `cand-${c.idNum}-${idx}`,
            applicationId: `app-${c.idNum}-${idx}`,
            appliedAtMs: c.appliedAtMs,
            districtPreferences: [c.pref1, c.pref2, c.pref3],
            requiresGroundFloor: c.requiresGroundFloor,
            requiresScribe: c.requiresScribe,
          }));

          const slots: AllocationSlotInput[] = rawSlots.map((s, idx) => ({
            centreShiftId: `cs-${idx}`,
            centreId: `c-${idx}`,
            centreCode: `C${String(idx).padStart(3, '0')}`,
            districtCode: s.districtCode,
            shiftCode: 'S1',
            hasGroundFloor: s.hasGroundFloor,
            supportsScribe: s.supportsScribe,
            remainingCapacity: s.remainingCapacity,
            nextSeatSequenceStart: 0,
          }));

          const resultA = allocateCandidatesDeterministically(candidates, slots);
          const resultB = allocateCandidatesDeterministically([...candidates].reverse(), [...slots].reverse());

          expect(resultA.assignments).toEqual(resultB.assignments);

          const seenCandidates = new Set<string>();
          const slotMap = new Map(slots.map((s) => [s.centreShiftId, s]));
          const candMap = new Map(candidates.map((c) => [c.candidateId, c]));

          for (const a of resultA.assignments) {
            expect(seenCandidates.has(a.candidateId)).toBe(false);
            seenCandidates.add(a.candidateId);

            const slot = slotMap.get(a.centreShiftId)!;
            const cand = candMap.get(a.candidateId)!;
            if (cand.requiresGroundFloor) expect(slot.hasGroundFloor).toBe(true);
            if (cand.requiresScribe) expect(slot.supportsScribe).toBe(true);
          }

          for (const [csId, count] of resultA.slotAllocationsCount.entries()) {
            expect(count).toBeLessThanOrEqual(slotMap.get(csId)!.remainingCapacity);
          }
        },
      ),
      { numRuns: 50 },
    );
  });

  it('stress-allocates 900,000 (9 lakh) synthetic candidates across 450 centres / 30 districts / 3 shifts deterministically', () => {
    const rng = createSeededRng(42);
    const districts = Array.from({ length: 30 }, (_, i) => `DIST-${String(i + 1).padStart(2, '0')}`);

    // 450 centres * 3 shifts = 1,350 slots; 700 seats per slot = 945,000 total capacity
    const slots: AllocationSlotInput[] = [];
    for (let c = 0; c < 450; c += 1) {
      const districtCode = districts[c % 30]!;
      const centreCode = `CTR-${String(c + 1).padStart(3, '0')}`;
      const hasGroundFloor = Math.floor(c / 30) % 2 === 0;
      const supportsScribe = Math.floor(c / 30) % 3 === 0;
      for (const shiftCode of ['S1', 'S2', 'S3']) {
        slots.push({
          centreShiftId: `cs-${c}-${shiftCode}`,
          centreId: `ctr-${c}`,
          centreCode,
          districtCode,
          shiftCode,
          hasGroundFloor,
          supportsScribe,
          remainingCapacity: 1000,
          nextSeatSequenceStart: 0,
        });
      }
    }

    const CANDIDATE_COUNT = 900_000;
    const candidates: AllocationCandidateInput[] = new Array(CANDIDATE_COUNT);
    for (let i = 0; i < CANDIDATE_COUNT; i += 1) {
      const d1 = Math.floor(rng() * 30);
      const d2 = (d1 + 1 + Math.floor(rng() * 10)) % 30;
      const d3 = (d2 + 1 + Math.floor(rng() * 10)) % 30;
      candidates[i] = {
        candidateId: `C${String(i).padStart(7, '0')}`,
        applicationId: `A${String(i).padStart(7, '0')}`,
        appliedAtMs: 1_700_000_000_000 + Math.floor(rng() * 1_000_000),
        districtPreferences: [districts[d1]!, districts[d2]!, districts[d3]!],
        requiresGroundFloor: rng() < 0.05,
        requiresScribe: rng() < 0.02,
      };
    }

    const started = Date.now();
    const result = allocateCandidatesDeterministically(candidates, slots);
    const elapsedMs = Date.now() - started;

    expect(result.assignments).toHaveLength(CANDIDATE_COUNT);
    expect(result.unallocatedCandidateIds).toHaveLength(0);
    expect(elapsedMs).toBeLessThan(20_000);
  }, 30_000);
});
