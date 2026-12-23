# Person 2 to Person 1 Integration Contract

Status: **CONFIRMED**

This document defines the read-only data interface consumed by `scripts/generate-report.ts` from Person 1's SQLite store (`data/proofshift.db`) and `evidence/` directory.

## 1. Integration boundary

Person 1 owns:

- SQLite schema and database implementation (`src/lib/db.ts`).
- Omega worker orchestration (`src/workflow.ts`, `src/shift.ts`).
- Worker results and checkpoints (`src/workers/*.ts`, `src/lib/checkpoint.ts`).
- Tirion test and fix generation (`src/lib/tirion.ts`).
- Docker test execution (`src/lib/sandbox.ts`).
- SonarQube gate checks (`src/lib/sonar.ts`).
- Git and GitHub operations (`src/lib/git.ts`, `src/lib/github.ts`).

Person 2 owns:

- `templates/proof-card.html`.
- `scripts/generate-report.ts`.
- Static Proof Card and Morning Report output (`runs/morning-report.html`).
- Mock preview fixtures (`fixtures/mock-evidence.json`).
- Demo, README, reproduction, and submission documentation.

`scripts/generate-report.ts` opens `data/proofshift.db` strictly with `{ readOnly: true }` and never mutates SQLite tables or `evidence/` artifacts.

## 2. Confirmed SQLite source

Person 1 writes state to `data/proofshift.db` (WAL mode, `synchronous = FULL`) and files under `evidence/<jobId>/`:

- `jobs`: `id`, `issue_repo`, `issue_number`, `base_ref`, `title`, `issue_url`, `status`, `created_at`, `updated_at`
- `verdicts`: `job_id`, `outcome`, `summary`, `pr_url`, `created_at`
- `evidence`: `id`, `job_id`, `stage`, `kind`, `key`, `data` (JSON), `file_path`, `sha256`, `created_at`
- `runs`: `id`, `pid`, `status`, `resumed_from`, `log_path`, `started_at`, `heartbeat_at`, `ended_at`
- `checkpoints`: `job_id`, `key`, `payload`, `created_at` (internal to recovery)

Key `evidence.kind` entries mapped by `loadEvidenceFromSqlite` in `scripts/generate-report.ts`:

- `reproduction_run`: `attempt`, `run`, `passed`, `exitCode`, and bounded output from `file_path`
- `failing_test`: `path`, `signature`, `attempt`, and row `sha256`
- `quality_gate`: `status` (`OK` -> `PASSED`, `ERROR`/`WARN` -> `FAILED`, `NONE` -> `BLOCKED`), `dashboardUrl`
- `pull_request`: `url`

## 3. Verdict mapping

| Person 1 `verdicts.outcome` | Proof Card `Verdict` | Notes |
| --- | --- | --- |
| `verified` | `PROVEN` | Verified against 3 failed repro runs, error signature, and protected test hash (otherwise downgraded to `BLOCKED`) |
| `not_reproduced` | `NOT_REPRODUCED` | No qualifying failing test was found |
| `fix_failed` | `NEEDS_CONFIRMATION` | Bug reproduced, but no candidate fix passed all checks |
| `gate_failed` | `BLOCKED` | Tests passed, SonarQube quality gate did not pass (`FAILED`) |
| `incomplete` (or no verdict) | `BLOCKED` | Run interrupted or errored before completion |

## 4. Usage

Generate from live SQLite evidence:

```bash
npm run report
# equivalent to:
node scripts/generate-report.ts data/proofshift.db runs/morning-report.html
```

Generate from the clearly labelled synthetic mock fixture:

```bash
node scripts/generate-report.ts fixtures/mock-evidence.json runs/morning-report.html
```

## 5. Rendering guarantees

- All external text (`title`, `issueReference`, `summary`, logs) is HTML-escaped.
- Links allow only `http://` or `https://`.
- Real SQLite exports always set `mock: false` and never render the `MOCK ONLY` banner.
- Mock exports (`mock: true`) always display the `MOCK ONLY` warning banner.
- Missing fields render honestly as `Unavailable` or `NOT RUN`.
