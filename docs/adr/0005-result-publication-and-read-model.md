# ADR-0005: Result Publication Gate & Independent Read Model

## Status

Accepted

## Context

Results must remain inaccessible before the announced publication time, must become available atomically at publication time, and candidate result lookups (20 lakh in 1 hour) must continue working even when scoring services are stopped.

## Decision

1. **Authoritative Publication State**: `results-service` owns `result_revisions` (immutable numbered revisions) and `publication_state` (single-row pointer to `active_revision_id` and `scheduled_publish_at`).
2. **Injectable Clock**: `results-service` reads time via an injected `Clock` interface so scheduled publication can be tested deterministically.
3. **Pre-Computed Read Model**: Before publication, `results-service` materialises `candidate_result_read_models` in `results_db` and warms Redis (`result:cand:{candidateId}`). Lookup endpoints read only from Redis -> `candidate_result_read_models` and never call `assessment-service`.
4. **Publication Gate**: Transitioning a revision to `PUBLISHED` verifies that `assessment-service` reported `unresolvedManualReviewCount === 0`.

## Consequences

- Complete runtime decoupling from `assessment-service` and `scoring-worker` during result-day traffic spikes.
- Corrections create a new numbered revision (`v2`, `v3`) without mutating historical revisions.
