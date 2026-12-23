# ProofShift

**No Proof. No Ticket.**

ProofShift is an evidence-first autonomous overnight engineer that turns GitHub bug reports into reproducible evidence and verified fixes—without allowing unproven code into a pull request. Human review and approval remain mandatory before any merge.

## Non-Negotiables

1. **Evidence comes from running code, not LLM opinion.** A bug counts as reproduced only when a generated test fails across three runs with the same error signature.
2. **Dual quality gate before any PR.** Candidate fixes must pass the target test suite in a clean clone *and* pass the real SonarQube Cloud quality gate.
3. **Honest reporting.** Incomplete or failing checks are recorded as `incomplete`, `not_reproduced`, `fix_failed`, or `gate_failed`—confidence is never fabricated.
4. **Checkpoint-level crash recovery.** Interrupted shifts resume from the last completed stage without repeating finished work.
5. **Human-in-the-loop merge.** ProofShift opens draft pull requests only and has no merge call.

## Architecture

Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`) orchestrates three sequential workers with SQLite checkpoints and evidence persistence:

| Worker | Stages | Primary Tools |
| --- | --- | --- |
| **Investigator** (`src/workers/investigator.ts`) | `prepare`, `reproduce` | Omega + Tirion + Docker |
| **Engineer** (`src/workers/engineer.ts`) | `fix` | Tirion CLI + Git |
| **Verifier** (`src/workers/verifier.ts`) | `verify_tests`, `verify_quality`, `open_pr` | Docker + SonarQube Cloud + GitHub |

```text
GitHub issue
    -> Investigator: clone target commit, run baseline tests, ask Tirion for failing test, run 3x
    -> Engineer: create proofshift/<job> branch, ask Tirion for minimal fix, test in sandbox
    -> Verifier: fresh clone + install, byte-for-byte test check, full suite, SonarQube gate, draft PR
    -> SQLite (data/proofshift.db) + evidence/ -> Morning Report & Proof Cards (scripts/generate-report.ts)
```

## Tech Stack & Tools

- **Runtime:** Node.js >= 22.18 (TypeScript executed natively via type stripping)
- **Primary coding agent:** [Tirion](https://github.com/tirioncode/tirion) (`tirion --prompt`) — writes every reproduction test and candidate fix
- **Supporting coding tool:** Claude Code (used during development/review alongside Tirion)
- **Orchestration:** Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`)
- **Verification & Isolation:** Docker (`--network=none`), Vitest, SonarQube Cloud (`@sonar/scan`), Node SQLite (`node:sqlite`)

## Prerequisites & Installation

1. **Node.js >= 22.18** (e.g. `nvm install 24 && nvm use 24`)
2. **Docker** running Linux containers (unless using `SANDBOX=local` for local testing)
3. **Tirion CLI** installed and authenticated (`tirion auth login` / `tirion doctor`)
4. **Install dependencies and create `.env`:**

```bash
npm install
cp .env.example .env
```

Fill in `.env` with your target fork (`TARGET_REPO`), GitHub token (`GITHUB_TOKEN`), SonarQube Cloud settings (`SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY`, `SONAR_TOKEN`), and work queue (`ISSUES` or `ISSUE_LABEL`).

## Usage

Check tools, Docker, GitHub access, and SonarQube connectivity:

```bash
npm run doctor
```

Analyse the unfixed target repository once so SonarQube can evaluate candidate fixes:

```bash
npm run cli -- baseline-scan
```

Run one issue end-to-end (or resume it from checkpoints):

```bash
npm run cli -- run <issue-number>
```

Retry an `incomplete` job, inspect verdicts, or start an unattended overnight shift:

```bash
npm run cli -- retry <issue-number>
npm run status
npm start
```

Generate the HTML Morning Report & Proof Cards from SQLite (or from the mock fixture):

```bash
npm run report
# or for the clearly labelled mock preview:
node scripts/generate-report.ts fixtures/mock-evidence.json runs/morning-report.html
```

## Development & Verification

```bash
npm run typecheck
npm test
```

## Safety & Crash Recovery

- **Network-isolated test sandbox:** Target test suites run in Docker with networking disabled and without `.git` mounted.
- **Prompt injection guardrails:** Untrusted issue bodies are written to a git-ignored task file (`.proofshift/TASK.md`), never passed directly as CLI flags.
- **Protected files:** Fixes that modify tests, lockfiles, manifests, or tool configuration are rejected.
- **Crash recovery:** Both Omega workflow checkpoints and per-stage SQLite results (`PRAGMA synchronous = FULL`) prevent repeating completed stages after a kill/restart. See [docs/CHECKPOINTS.md](docs/CHECKPOINTS.md).

## Documentation

- [Architecture & SQLite data contract](docs/ARCHITECTURE.md)
- [Worker responsibilities](docs/AGENTS.md)
- [Checkpoints & crash recovery](docs/CHECKPOINTS.md)
- [Report integration contract](docs/PERSON2_INTEGRATION_CONTRACT.md)
- [Target reproduction log](docs/REPRODUCTION.md)
- [Demo script](docs/DEMO.md)
- [Submission checklist](docs/SUBMISSION.md)

## License

MIT — see [LICENSE](LICENSE).
