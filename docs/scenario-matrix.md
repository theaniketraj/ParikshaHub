# ParikshaHub — Scenario Completion Matrix

| Scenario | Level | Description | Implemented | Automated test | Runner verified | Status |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Minimum | Duplicate and delayed payment callbacks | Yes | Yes | Yes | PASS |
| 2 | Minimum | Large deterministic allocation (incl. 9 lakh stress) | Yes | Yes | Yes | PASS |
| 3 | Strong | Centre cancellation and targeted reallocation | Yes | Yes | Yes | PASS |
| 4 | Minimum | Worker killed during admit-card generation | Yes | Yes | Yes | PASS |
| 5 | Strong | Photo update high-priority admit-card reissue | Yes | Yes | Yes | PASS |
| 6 | Strong | Offline/late/out-of-order attendance reconciliation | Yes | Yes | Yes | PASS |
| 7 | Minimum | Interrupted and duplicate scan batch upload | Yes | Yes | Yes | PASS |
| 8 | Strong | Corrupt image isolation without worker poison | Yes | Yes | Yes | PASS |
| 9 | Strong | Manual review backlog blocks publication gate | Yes | Yes | Yes | PASS |
| 10 | Minimum | Revised answer key, re-scoring & objection refunds | Yes | Yes | Yes | PASS |
| 11 | Strong | Worker killed mid re-scoring & safe resume | Yes | Yes | Yes | PASS |
| 12 | Strong | Normalisation edge cases & merit tie-breaking | Yes | Yes | Yes | PASS |
| 13 | Strong | Scheduled atomic result publication (clock-driven) | Yes | Yes | Yes | PASS |
| 14 | Strong | Result lookup independence when scoring stopped | Yes | Yes | Yes | PASS |
| 15 | Strong | Result correction creates new revision & department replay | Yes | Yes | Yes | PASS |
| 16 | Strong | SMS 100/s limit, 2% silent loss & WhatsApp fallback | Yes | Yes | Yes | PASS |
| 17 | Outstanding | Department offline 24h recovery & signature verification | Yes | Yes | Yes | PASS |
| 18 | Outstanding | Event schema evolution & version coexistence | Yes | Yes | Yes | PASS |
