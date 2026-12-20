export interface AllocationCandidateInput {
  candidateId: string;
  applicationId: string;
  appliedAtMs: number;
  districtPreferences: readonly [string, string, string];
  requiresGroundFloor: boolean;
  requiresScribe: boolean;
}

export interface AllocationSlotInput {
  centreShiftId: string;
  centreId: string;
  centreCode: string;
  districtCode: string;
  shiftCode: string;
  hasGroundFloor: boolean;
  supportsScribe: boolean;
  remainingCapacity: number;
  nextSeatSequenceStart: number;
}

export interface SeatAssignment {
  candidateId: string;
  applicationId: string;
  centreShiftId: string;
  centreId: string;
  seatNumber: string;
}

export interface AllocationOutput {
  assignments: SeatAssignment[];
  unallocatedCandidateIds: string[];
  slotAllocationsCount: Map<string, number>;
}

/**
 * Deterministic seat allocation algorithm:
 * 1. Sort candidates by (appliedAtMs ASC, candidateId ASC) — never rely on input order.
 * 2. Group active centre-shift slots by districtCode, sorted by (centreCode ASC, shiftCode ASC).
 * 3. For each candidate, scan districtPreferences[0..2] and pick the first slot with remainingCapacity > 0
 *    that satisfies (!requiresGroundFloor || hasGroundFloor) and (!requiresScribe || supportsScribe).
 * 4. Identical inputs always produce byte-identical assignments.
 */
export function allocateCandidatesDeterministically(
  candidates: readonly AllocationCandidateInput[],
  slots: readonly AllocationSlotInput[],
): AllocationOutput {
  const sortedCandidates = [...candidates].sort((a, b) => {
    if (a.appliedAtMs !== b.appliedAtMs) {
      return a.appliedAtMs - b.appliedAtMs;
    }
    return a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0;
  });

  interface MutableSlot extends AllocationSlotInput {
    allocatedInRun: number;
  }

  const slotsByDistrict = new Map<string, MutableSlot[]>();
  for (const slot of slots) {
    if (slot.remainingCapacity <= 0) continue;
    let list = slotsByDistrict.get(slot.districtCode);
    if (!list) {
      list = [];
      slotsByDistrict.set(slot.districtCode, list);
    }
    list.push({ ...slot, allocatedInRun: 0 });
  }

  for (const list of slotsByDistrict.values()) {
    list.sort((a, b) => {
      if (a.centreCode !== b.centreCode) {
        return a.centreCode < b.centreCode ? -1 : 1;
      }
      return a.shiftCode < b.shiftCode ? -1 : a.shiftCode > b.shiftCode ? 1 : 0;
    });
  }

  const assignments: SeatAssignment[] = [];
  const unallocatedCandidateIds: string[] = [];
  const assignedCandidates = new Set<string>();

  for (const candidate of sortedCandidates) {
    if (assignedCandidates.has(candidate.candidateId)) {
      continue;
    }

    let matchedSlot: MutableSlot | undefined;

    for (const districtCode of candidate.districtPreferences) {
      const districtSlots = slotsByDistrict.get(districtCode);
      if (!districtSlots) continue;

      for (const slot of districtSlots) {
        if (slot.remainingCapacity <= 0) continue;
        if (candidate.requiresGroundFloor && !slot.hasGroundFloor) continue;
        if (candidate.requiresScribe && !slot.supportsScribe) continue;
        matchedSlot = slot;
        break;
      }

      if (matchedSlot) break;
    }

    if (!matchedSlot) {
      unallocatedCandidateIds.push(candidate.candidateId);
      continue;
    }

    matchedSlot.remainingCapacity -= 1;
    matchedSlot.allocatedInRun += 1;
    const seatSeq = matchedSlot.nextSeatSequenceStart + matchedSlot.allocatedInRun;
    const seatNumber = `${matchedSlot.centreCode}-${matchedSlot.shiftCode}-${String(seatSeq).padStart(4, '0')}`;

    assignedCandidates.add(candidate.candidateId);
    assignments.push({
      candidateId: candidate.candidateId,
      applicationId: candidate.applicationId,
      centreShiftId: matchedSlot.centreShiftId,
      centreId: matchedSlot.centreId,
      seatNumber,
    });
  }

  const slotAllocationsCount = new Map<string, number>();
  for (const list of slotsByDistrict.values()) {
    for (const slot of list) {
      if (slot.allocatedInRun > 0) {
        slotAllocationsCount.set(slot.centreShiftId, slot.allocatedInRun);
      }
    }
  }

  return {
    assignments,
    unallocatedCandidateIds,
    slotAllocationsCount,
  };
}
