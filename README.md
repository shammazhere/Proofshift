# ProofShift

**No Proof. No Ticket.**

ProofShift is an autonomous overnight software engineer that turns GitHub bug reports into **reproducible evidence** and **verified draft pull requests**—without allowing unproven code into a pull request. Human review and approval are always mandatory before any merge.

Built with **Omega**, **Tirion**, **SonarQube Cloud**, **Docker**, and **Node.js / TypeScript**.

---

## Core Guarantees

1. **Evidence comes from running code, not LLM opinion.** A bug counts as reproduced only when a generated test fails across **3 independent runs** with the same normalized error signature.
2. **Dual gate before any PR.** Candidate fixes must pass the target test suite in a fresh clone *and* pass the real **SonarQube Cloud** quality gate.
3. **Honest reporting.** Incomplete, flaky, or blocked runs are recorded truthfully (`not_reproduced`, `fix_failed`, `gate_failed`, `incomplete`). Confidence is never fabricated.
4. **Checkpoint-level crash recovery.** Interrupted shifts resume from the last finished stage in SQLite without repeating completed work.
5. **Human-in-the-loop merges.** ProofShift opens **draft pull requests only** and contains no merge operation.

---

## How ProofShift Works (Architecture)

```text
GitHub issue (e.g. made-in-common/node-modules-inspector#209)
    │
    ▼
Night Shift (src/shift.ts) ── queue polling, heartbeat, crash detection
    │
    ▼
Omega Workflow (src/workflow.ts) ── checkpoint persisted after every stage
    │
    ├── Investigator (src/workers/investigator.ts)
    │     1. prepare         clone reported commit, install deps, run baseline suite
    │     2. reproduce       Tirion writes 1 failing test → run 3× in Docker (no network)
    │
    ├── Engineer (src/workers/engineer.ts)
    │     3. fix             create proofshift/<job> branch, Tirion writes minimal fix,
    │                        reject protected-file edits, run failing test + full suite
    │
    └── Verifier (src/workers/verifier.ts)
          4. verify_tests    fresh clone + install, verify test SHA-256 byte-for-byte,
                             re-run failing test + full suite in Docker (no network)
          5. verify_quality  run SonarQube scanner (with lcov.info if present), read real gate
          6. open_pr         re-check both gates for exact commit, push branch, open draft PR
    │
    ▼
SQLite (data/proofshift.db) + evidence/ ──► Morning Report HTML (scripts/generate-report.ts)
```

---

## What Our Agents Do

ProofShift runs three focused **Omega workers** across six checkpointed stages. Each stage exchanges persisted artifacts—not chat history—and allows at most **2 retries** (3 attempts total) with timeouts and idempotency keys.

### 1. Investigator (`src/workers/investigator.ts`)
- **`prepare`:** Fetches the GitHub issue, clones the target repository at `TARGET_REF` (or `TARGET_BASE_BRANCH`), installs dependencies inside Docker, and runs the existing test suite to record a baseline.
- **`reproduce`:** Writes the untrusted bug report into a git-ignored file (`.proofshift/TASK.md`) and invokes **Tirion** (`tirion --prompt`) to create a single failing regression test. Any edits outside that test file are discarded. ProofShift then runs the test **3 times** in a network-disabled Docker container. The bug is accepted as proven only if all 3 runs fail cleanly with the same error signature (and matching error type when named in the report).
- **Guardrail:** ProofShift explicitly tells Tirion not to run the test suite itself during `reproduce`, and handles Tirion's `Completion recovery` check (`allowFailingCheck` in `src/lib/tirion.ts`) so deliberately failing reproduction tests aren't mistakenly discarded.

### 2. Engineer (`src/workers/engineer.ts`)
- **`fix`:** Creates branch `proofshift/<job>`, commits the proven failing test, and invokes **Tirion** for the smallest possible source fix. Any candidate that modifies tests, manifests, lockfiles, or tool/CI configuration is automatically rejected (`src/lib/analysis.ts`). Accepted candidates must pass both the new regression test and the full test suite in Docker.

### 3. Verifier (`src/workers/verifier.ts`)
- **`verify_tests`:** Trusts nothing from the Engineer's working directory. Makes a fresh clone at the fix commit, reinstalls dependencies, checks that the regression test matches its original **SHA-256** hash byte-for-byte, re-checks protected files, and runs both the regression test and full suite in Docker (`--network=none`).
- **`verify_quality`:** Runs the real **SonarQube Cloud** scanner (`@sonar/scan`) on that exact commit (`src/lib/sonar.ts`). When `coverage/lcov.info` is present, it passes `sonar.javascript.lcov.reportPaths` and excludes test files (`**/*.test.ts,**/*.spec.ts,**/__tests__/**`) from coverage. Only quality gate status `OK` passes.
- **`open_pr`:** Re-verifies from saved stage results that both tests and SonarQube passed for the exact same commit hash, pushes `proofshift/<job>`, and opens a **draft pull request** containing the full evidence table.

### Verdicts

| Verdict | Meaning | Draft PR Opened? |
| --- | --- | --- |
| `verified` | Reproduced 3/3, fixed, passed clean-clone tests, and passed the real SonarQube gate | **Yes (draft)** |
| `not_reproduced` | No qualifying failing test reproduced the bug on the reported code | No |
| `fix_failed` | Bug reproduced, but no candidate fix passed all checks within retry limits | No |
| `gate_failed` | Tests passed, but the real SonarQube quality gate did not return `OK` | No |
| `incomplete` | A tool, network, or provider error stopped verification (safe to retry) | No |

---

## Verified End-to-End Result (Issue #209)

ProofShift ran end-to-end against real open-source bug [`made-in-common/node-modules-inspector#209`](https://github.com/made-in-common/node-modules-inspector/issues/209) (pinned at buggy commit `3a0263f386`):

- **Reported error:** `TypeError: pkgJson.main?.endsWith is not a function` (when a package declares `"main": false`)
- **Investigator (`reproduce`):** Tirion wrote `packages/node-modules-tools/src/proofshift-issue-209.test.ts` and failed **3/3 runs** in Docker (`--network=none`)
- **Engineer (`fix`):** Produced the minimal 1-line fix in `packages/node-modules-tools/src/analyze-esm.ts` (commit `983de94cd0`):
  ```diff
  -  if (pkgJson.main?.endsWith('.node'))
  +  if (typeof pkgJson.main === 'string' && pkgJson.main.endsWith('.node'))
  ```
- **Verifier (`verify_tests`):** Fresh clone + install + SHA-256 test check — **129/129 tests passed**
- **Verifier (`verify_quality`):** First blocked the PR honestly with `gate_failed` (`new_coverage is 0.0`, limit `80`) when no `lcov.info` was uploaded; after supplying real Vitest coverage, passed **`OK`** with **`100%` coverage** on the changed line, **0 new issues**, and **0.0% duplications** ([SonarCloud Summary](https://sonarcloud.io/summary/new_code?id=shammazhere_node-modules-inspector&branch=main))
- **Verifier (`open_pr`):** Resumed directly from saved checkpoints in **5 seconds** and opened draft PR [`shammazhere/-node-modules-inspector#1`](https://github.com/shammazhere/-node-modules-inspector/pull/1)
- **Artifacts:** Live HTML Proof Card in [runs/morning-report.html](runs/morning-report.html) and execution log in [runs/manual-issue-209.log](runs/manual-issue-209.log)

---

## Prerequisites

- **Node.js `>= 22.18`** (tested on `v24.24.0`; TypeScript runs natively via type stripping)
- **Docker** running Linux containers (default sandbox image: `node:22-bookworm-slim`)
- **[Tirion CLI](https://github.com/tirioncode/tirion)** installed and authenticated with a model provider (`tirion auth login --setup`, verified via `tirion doctor`)
- **SonarQube Cloud** project for your forked target repository (**Automatic Analysis turned OFF**, since ProofShift runs `@sonar/scan` locally before pushing any PR)
- **GitHub Fine-Grained PAT** scoped to your target fork with:
  - `Contents`: Read and write
  - `Pull requests`: Read and write
  - `Issues`: Read
  - `Workflows`: Read and write *(needed when pushing a branch created from an older commit whose workflow history differs from the default branch)*

---

## Setup & Configuration

```bash
git clone https://github.com/shammazhere/Proofshift.git
cd Proofshift
npm install
cp .env.example .env
```

Edit `.env` (never commit `.env`):

| Variable | Purpose |
| --- | --- |
| `TARGET_REPO` | Forked repository that receives branches and draft PRs (`owner/name`) |
| `ISSUE_REPO` | Repo holding the issues (leave empty to use `TARGET_REPO`) |
| `TARGET_CLONE_URL` | Optional local clone path or alternate Git URL (pushes still go to `TARGET_REPO`) |
| `TARGET_BASE_BRANCH` | Target base branch for PRs (e.g. `main`) |
| `TARGET_REF` | Optional commit SHA to start from (buggy commit) |
| `TARGET_INSTALL_COMMAND` | Dependency install command run inside Docker |
| `TARGET_TEST_COMMAND` | Single-test command (`{test}` is replaced with the generated test path) |
| `TARGET_FULL_TEST_COMMAND` | Full regression test command |
| `TARGET_TEST_DIR` / `TARGET_TEST_SUFFIX` | Folder and filename suffix for generated reproduction tests |
| `ISSUES` / `ISSUE_LABEL` | Comma-separated issue numbers and/or open-issue label to poll |
| `SHIFT_HOURS` / `POLL_MINUTES` | Duration and polling interval for `npm start` |
| `TIRION_BIN` / `TIRION_ARGS` | Tirion binary and JSON array of extra CLI flags passed before `--prompt` |
| `SANDBOX` / `SANDBOX_IMAGE` | `docker` (network-disabled isolation) or `local` (unisolated, marked in evidence) |
| `SONAR_HOST_URL` / `SONAR_ORGANIZATION` / `SONAR_PROJECT_KEY` / `SONAR_TOKEN` / `SONAR_ANALYSIS` | SonarQube Cloud settings (`main` for free plans without branch analysis, or `branch`) |
| `GITHUB_TOKEN` | Fine-grained GitHub PAT for `TARGET_REPO` |
| `GIT_AUTHOR_NAME` / `GIT_AUTHOR_EMAIL` | Commit author used for ProofShift commits in the target repo |

Example low-latency `TIRION_ARGS` entry:

```dotenv
TIRION_ARGS=["--build-provider-profile","google","--build-base-model","gemini-3.1-flash-lite","--reasoning-effort","low","--no-subagents","--no-memory-auto-save","--ephemeral"]
```

---

## How to Run the Agents

### 1. Check all dependencies and credentials
```bash
npm run doctor
```
Verifies `git`, `tirion`, Docker Linux containers, commit author, GitHub push access, SonarQube Cloud project reachability, and work queue settings.

### 2. Run a baseline SonarQube scan (first time per target project)
```bash
npm run cli -- baseline-scan
```
Analyses the unfixed target commit once so SonarQube Cloud can compute a quality gate on candidate fixes.

### 3. Run one issue end-to-end (or resume it)
```bash
npm run cli -- run 209
```

### 4. Retry an `incomplete` job (reuses all finished checkpoints)
```bash
npm run cli -- retry 209
```

### 5. Start the unattended overnight shift
```bash
npm start
```
Runs for `SHIFT_HOURS`, records timestamped logs in `runs/`, maintains a heartbeat in SQLite, detects dead/interrupted runs on restart, and resumes unfinished jobs first.

### 6. Inspect verdicts and generate the Morning Report
```bash
npm run status
npm run report
```
Opens or updates `runs/morning-report.html` directly from `data/proofshift.db` (read-only). You can also render the clearly labelled synthetic mock preview:

```bash
node scripts/generate-report.ts fixtures/mock-evidence.json runs/morning-report.html
```

### 7. Run typecheck and automated tests
```bash
npm run typecheck
npm test
```
Runs all 5 Vitest suites (`unit`, `pipeline`, `gates`, `recovery`, and `generate-report`), including automated kill-and-resume crash-recovery and quality-gate blocking tests.

---

## Crash Recovery & Safety

- **Two-layer checkpoints:** Omega saves workflow checkpoints after every stage, and ProofShift saves per-stage/per-attempt results in SQLite with `PRAGMA journal_mode = WAL` and `PRAGMA synchronous = FULL`. See [docs/CHECKPOINTS.md](docs/CHECKPOINTS.md).
- **Network-isolated execution:** All test runs execute inside Docker with `--network none`, `--cap-drop ALL`, `--security-opt no-new-privileges`, memory/PID limits, and `.git` masked via `--tmpfs /app/.git`.
- **Prompt-injection boundary:** Issue text is written to `.proofshift/TASK.md` marked strictly as data, never interpolated onto a shell command line.
- **Secret isolation:** `GITHUB_TOKEN` and `SONAR_TOKEN` are stripped from Tirion and test subprocess environments, and saved logs/evidence are redacted.
- **HTML safety:** `scripts/generate-report.ts` escapes all external fields and restricts clickable URLs to `http://` / `https://`.

---

## Tech Stack & Tool Disclosure

- **Primary coding agent:** [Tirion](https://github.com/tirioncode/tirion) (`tirion --prompt`) — writes every reproduction test and fix in ProofShift's pipeline.
- **Orchestration & memory:** Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`)
- **Quality gate & isolation:** SonarQube Cloud (`@sonar/scan`), Docker, Vitest, Node SQLite (`node:sqlite`)
- **Supporting development tools:** Claude Code (used during initial planning/development support) and Antigravity IDE / Gemini (used for debugging, integration fixes, and documentation).

---

## Project Structure

```text
Proofshift/
├── src/
│   ├── index.ts                      CLI (doctor, run, retry, status, baseline-scan)
│   ├── workflow.ts                   Omega workflow + 6-stage pipeline
│   ├── shift.ts                      Unattended overnight shift loop + heartbeat
│   ├── doctor.ts                     Pre-flight environment & API checks
│   ├── workers/
│   │   ├── investigator.ts           Stage 1–2: prepare, reproduce (3× Docker runs)
│   │   ├── engineer.ts               Stage 3: minimal fix on proofshift/<job>
│   │   └── verifier.ts               Stage 4–6: clean-clone tests, Sonar gate, draft PR
│   └── lib/                          tirion, sonar, github, git, sandbox, db, checkpoint, analysis, config
├── scripts/
│   ├── start-night-shift.ts          Overnight shift entrypoint
│   └── generate-report.ts            Read-only SQLite/JSON → HTML Morning Report generator
├── templates/proof-card.html         Responsive HTML Proof Card template
├── fixtures/mock-evidence.json       Clearly labelled synthetic preview data
├── tests/                            5 Vitest suites (unit, pipeline, gates, recovery, report)
├── runs/                             Committed shift logs & generated Morning Report
├── evidence/                         Generated per-job logs, tests, patches (gitignored)
└── docs/                             Architecture, workers, checkpoints, contracts, demo & submission
```

## Documentation

- [Architecture & SQLite Data Contract](docs/ARCHITECTURE.md)
- [Worker Responsibilities](docs/AGENTS.md)
- [Checkpoints & Crash Recovery](docs/CHECKPOINTS.md)
- [Report Integration Contract](docs/PERSON2_INTEGRATION_CONTRACT.md)
- [Target Reproduction Notes](docs/REPRODUCTION.md)
- [Demo Script](docs/DEMO.md)
- [Submission Checklist](docs/SUBMISSION.md)

## License

MIT — see [LICENSE](LICENSE).
