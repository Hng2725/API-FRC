# Fault evidence verification — 2026-12-18

Scope: post-merge plan Task 2, fault runner corrections. No Docker fault was run during implementation because the parent owns sequential stack verification.

RED: `npx vitest run services/order/tests/fault-evidence.test.ts`, 11:45 Asia/Saigon, exit 1. All 5 initial regressions failed: missing correlated-attempt and cleanup helpers; restore recovery observed 0 instead of 4000 ms; full-body latency observed 0 instead of 400 ms.

GREEN: same command, 11:48 Asia/Saigon, exit 0, 7/7 tests. Additional tests verify bounded HTTP, real stock parsing/rejection, and restoration before publication failure. `npx tsc -p tsconfig.tests.json --noEmit`, scoped ESLint, and `node --check` for all three fault modules passed.

Evidence contract:

- Existing `<scenario>.json` remains a records array; CSV remains compatible.
- `<scenario>.summary.json` explicitly records `passed`, `error`, `cleanup.passed`, `cleanup.readiness`, and completed record count. Execution, empty records, cleanup command/readiness, or publication errors fail the process.
- `attempts` counts correlated initial-request Order-to-Catalog log entries; `attemptLog` retains only allowlisted measurement fields. Gateway and worker requests are excluded. Missing correlated logs fail the run.
- Recovery starts immediately before the restore command, including Compose/readiness time. `restoreStartedAt` is retained. HTTP latency includes body consumption.
- Stock is observed through GET, including the cutoff case. F2 observes decreased stock and Order PENDING before recovery and retains the observation time/status.
- Compose calls are asynchronous and finite; HTTP requests have finite deadlines and close connections across container recreation. Cleanup always restores normal Catalog config and checks readiness through Gateway.

Parent reran both fault commands on 2026-12-18 after the atomic-publication fix: both exit 0, passed=true and cleanup/readiness passed. Latest F1 and F2 folders plus actual metrics are recorded in tests/evidence/post-merge-fixes/verification.json. F1 recovery observed 4937 ms from restore trigger, F2 5168 ms; these are measurements of this run, not expected constants. The 10 fault unit tests include late-write failures with fresh/stale summaries.
