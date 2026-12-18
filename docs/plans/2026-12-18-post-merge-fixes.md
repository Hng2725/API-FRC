# Post-merge Order verification fixes

> For agentic workers: execute task-by-task with TDD and independent final review. User authorized fixes after review of ed9af63.

**Goal:** Fix six integration/reliability findings in tests/evidence/merge-review-20261218/summary.json.
**Architecture:** Preserve services/public APIs. Persist last reconciliation claim in Order DB; atomically select least-recently-tried batches. Harden fault/Newman evidence and current operational checks.
**Tech Stack:** Existing Express, strict TypeScript, PostgreSQL, Vitest, Compose, Node.
**Spec:** PLAN.md, member plans 03-Hieu/04-Duong, review summary above.

## Constraints and decisions
- Only C:/Users/BTL_API. No mobile/report work, no volume reset or migration edits, no new service/endpoint. Branch only; no push/merge.
- New nullable last_reconciled_at via forward migration; batch priority untried/oldest attempt then createdAt/id. Preserve updatedAt semantics, public schemas and conditional transitions. No HTTP inside transaction.
- Parent owns worker/root/docs and executes Docker tests sequentially. Independent agents own fault scripts and Newman runner respectively.
- User already authorized reviewed fixes; routine implementation choices do not require another approval.

## Review focus
- >50 unknown records; restart; concurrent batch claims; terminal states must not be overwritten.
- Missing attempt logs, cleanup errors and readiness failure must fail fault run.
- Measure stock directly, post-commit stock before recovery, recovery from restore trigger.
- Newman report missing/malformed/redaction/write failure must not publish raw evidence.
- Smoke checks actual Order placement/replay/lifecycle, Identity restart remains covered.

## 1. Worker fairness (parent)
Files: services/order/migrations/002_reconciliation_fairness.sql; modules/placement/repository.ts; modules/lifecycle/repository.ts; services/order/tests/reconciliation-fairness.integration.test.ts.
- [x] RED: isolated PostgreSQL temporary-table regression with 51 PENDING and CANCEL_PENDING rows; first 50 stay unknown, second tick/reconstructed repository processes 51st. Check unchanged updatedAt and concurrent distinct claims.
- [x] Forward migration/indexes; atomically claim batch by persisted last claim with row locks and status check; public interfaces unchanged.
- [x] GREEN integration and typecheck/unit checks.

## 2. Fault evidence and cleanup (agent)
Scope: tests/faults and focused unit tests only.
- [x] RED tests: recovery timer starts before restore; attempts parsed from correlated logs; failed cleanup fails operation.
- [x] Real attempts from Order logs/requestId/orderId; GET stock before/after including cutoff; verify allocation committed while PENDING; measure recovery before restore; bounded HTTP.
- [x] Finally restores and verifies readiness, reports passed/error/cleanup correctly, redacts secrets.
- [x] Focused unit GREEN; parent runs Docker faults sequentially.

## 3. Safe Newman evidence (agent)
Scope: tests/integration/run-postman.mjs and helper/tests only.
- [x] RED tests: nested/escaped tokens/password fields, absent/malformed report and publication failures.
- [x] Raw report in temporary directory; parse/sanitize/validate before publishing into ignored evidence subdirectory. Fail on report/redaction/write errors; remove raw temporary file in finally; retain Newman failure status.
- [x] Focused unit GREEN; parent runs real collection.

## 4. Integration and docs (parent)
Files: scripts/smoke.mjs; scripts/verify-hung.mjs; gateway/src/app.ts; services/order/openapi.yaml; README.md; PLAN.md; docs/DUONG-HANDOFF.md.
- [x] Smoke RED observed in prior turn: expected 501, actual 200. Check placement/replay/owner/detail/cancel/double-release/pickup-rejection, preserve restart state file.
- [x] Current Swagger label/descriptions, remove obsolete 501; retain OpenAPI 3.0.3.
- [x] Portable run path and Order guide/commands; mark historic faulty metrics superseded. Plan records fairness scheduling amendment only.
- [x] Verification runner covers Order E2E/Postman/faults, always stops test DBs/restores demo services on failure.
- [x] Full typecheck/lint/build/unit/OpenAPI/integration/rebuild/smoke/E2E/Postman/two faults/persistence; Chrome Swagger check.
- [x] Independent final review, fix concrete findings, commit scoped files and leave seven healthy demo containers.

## Verification result

2026-12-18, Node 22.24.0 / Windows / Docker PostgreSQL: full verify:hung passed 20 steps. After final review fixes, typecheck/lint and all 125 unit tests passed; both fault experiments reran with passed summaries and healthy cleanup. Integration: 30, smoke: 39, Postman: 27 requests / 50 assertions. Chrome authorized GET /orders returned 200. Combined evidence: tests/evidence/post-merge-fixes/verification.json.

Concurrency test caveat: independent callers share a PostgreSQL transaction client and prove durable rotation, not a real simultaneous SKIP LOCKED race. The supported deployment still uses one dispatcher process.
