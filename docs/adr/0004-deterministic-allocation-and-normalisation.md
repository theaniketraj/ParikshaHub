# ADR-0004: Deterministic Seat Allocation & Normalisation Arithmetic

## Status

Accepted

## Context

Seat allocation for up to 900,000 candidates must be 100% reproducible, respect 3 district preferences, application-time priority, centre/shift capacity, and accessibility constraints (ground-floor, scribe). Normalisation must compute `(raw - shift_mean) / shift_sd * overall_sd + overall_mean` without floating-point drift.

## Decision

1. **Seat Allocation**: Persist an immutable `AllocationRun` snapshot. Sort eligible candidates deterministically by `(appliedAt ASC, candidateId ASC)`. Sort centres within each preferred district by `(centreCode ASC, shiftCode ASC)`. Match each candidate to the first shift/centre with remaining capacity satisfying `(!requiresGroundFloor || hasGroundFloor)` and `(!requiresScribe || supportsScribe)`. Record capacity decrements atomically.
2. **Normalisation**: Use `decimal.js` (20-digit precision, `ROUND_HALF_UP` to 2 decimal places at final output). Use population standard deviation ($\sigma$). When `shift_sd == 0`, define normalised marks as `overall_mean` rounded to 2 decimal places.

## Consequences

- Zero dependence on unordered SQL results or JS `number` IEEE-754 rounding differences.
- 900,000-candidate allocation runs in-memory over sorted typed/indexed arrays in seconds and persists results in batched transactions.
