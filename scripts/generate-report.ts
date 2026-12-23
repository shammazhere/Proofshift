import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export type Verdict =
  | "PROVEN"
  | "NEEDS_CONFIRMATION"
  | "NOT_REPRODUCED"
  | "DUPLICATE"
  | "BLOCKED";

export interface TestRunEvidence {
  status: "pass" | "fail" | "error" | "not_run";
  exitCode: number | null;
  output: string | null;
}

export interface ProofCardEvidence {
  id: string;
  title: string;
  issueReference: string | null;
  issueUrl: string | null;
  verdict: Verdict;
  summary: string;
  runs?: [TestRunEvidence, TestRunEvidence, TestRunEvidence] | TestRunEvidence[] | null;
  errorType: string | null;
  errorMessage: string | null;
  stackInsideProjectCode: boolean | null;
  testPath: string | null;
  testHash: string | null;
  breakingCommit: string | null;
  suspectLocation: string | null;
  sonarGate: "PASSED" | "FAILED" | "PENDING" | "BLOCKED" | null;
  pullRequestUrl: string | null;
  duplicateOf: string | null;
  blockedReason: string | null;
  mock?: boolean;
}

export interface EvidenceExport {
  runId: string;
  generatedAt: string;
  cards: ProofCardEvidence[] | null;
  mock?: boolean;
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function safeLink(value: string | null): string {
  if (!value) return "Unavailable";
  if (!/^https?:\/\//i.test(value)) return escapeHtml(value);
  return `<a href="${escapeHtml(value)}" rel="noopener noreferrer">${escapeHtml(value)}</a>`;
}

function verdictClass(verdict: Verdict): string {
  return `verdict-${verdict.toLowerCase().replaceAll("_", "-")}`;
}

function runLabel(run: TestRunEvidence): string {
  if (run.status === "fail") return "FAIL";
  if (run.status === "pass") return "PASS";
  if (run.status === "error") return "ERROR";
  return "NOT RUN";
}

function normalizeRun(value: unknown): TestRunEvidence {
  if (!value || typeof value !== "object") {
    return { status: "not_run", exitCode: null, output: null };
  }

  const candidate = value as Partial<TestRunEvidence>;
  const status =
    candidate.status === "pass" ||
    candidate.status === "fail" ||
    candidate.status === "error"
      ? candidate.status
      : "not_run";

  return {
    status,
    exitCode:
      typeof candidate.exitCode === "number" && Number.isInteger(candidate.exitCode)
        ? candidate.exitCode
        : null,
    output: typeof candidate.output === "string" ? candidate.output : null,
  };
}

function normalizeRuns(value: unknown): [TestRunEvidence, TestRunEvidence, TestRunEvidence] {
  const entries = Array.isArray(value) ? value : [];
  return [normalizeRun(entries[0]), normalizeRun(entries[1]), normalizeRun(entries[2])];
}

export function normalizeCard(card: ProofCardEvidence): ProofCardEvidence {
  const runs = normalizeRuns(card.runs);
  const normalized = {
    ...card,
    runs,
  };

  if (
    card.verdict !== "PROVEN" &&
    card.verdict !== "NEEDS_CONFIRMATION" &&
    card.verdict !== "NOT_REPRODUCED" &&
    card.verdict !== "DUPLICATE" &&
    card.verdict !== "BLOCKED"
  ) {
    return {
      ...normalized,
      verdict: "BLOCKED",
      summary: "Unknown or incomplete verdict: evidence is unavailable.",
      blockedReason: "Unknown verdict value",
    };
  }

  if (card.verdict === "PROVEN" && card.mock !== true) {
    const hasThreeFailures = runs.every((run) => run.status === "fail");
    const hasErrorSignature =
      typeof card.errorType === "string" &&
      card.errorType.trim().length > 0 &&
      typeof card.errorMessage === "string" &&
      card.errorMessage.trim().length > 0;
    const hasNoStackMismatch = card.stackInsideProjectCode !== false;
    const hasProtectedTest =
      typeof card.testHash === "string" && card.testHash.trim().length > 0;

    if (!hasThreeFailures || !hasErrorSignature || !hasNoStackMismatch || !hasProtectedTest) {
      return {
        ...normalized,
        verdict: "BLOCKED",
        summary: "Incomplete verification evidence: this issue was not Proven.",
        blockedReason:
          card.blockedReason || "Missing or incomplete three-run reproduction evidence",
        sonarGate: card.sonarGate,
      };
    }
  }

  return normalized;
}

function requireCardField(card: ProofCardEvidence, name: keyof ProofCardEvidence): unknown {
  return card[name] ?? null;
}

export function renderProofCard(template: string, card: ProofCardEvidence): string {
  const normalizedCard = normalizeCard(card);
  const errorSignature =
    normalizedCard.errorType || normalizedCard.errorMessage
      ? [normalizedCard.errorType, normalizedCard.errorMessage].filter(Boolean).join(": ")
      : "Unavailable";

  const values: Record<string, string> = {
    "{{TITLE}}": escapeHtml(normalizedCard.title),
    "{{ISSUE_REFERENCE}}": normalizedCard.issueUrl
      ? safeLink(normalizedCard.issueUrl)
      : escapeHtml(normalizedCard.issueReference || "Issue reference unavailable"),
    "{{VERDICT_CLASS}}": escapeHtml(verdictClass(normalizedCard.verdict)),
    "{{VERDICT}}": escapeHtml(normalizedCard.verdict.replaceAll("_", " ")),
    "{{SUMMARY}}": escapeHtml(normalizedCard.summary || "Unavailable"),
    "{{RUN_1}}": escapeHtml(runLabel(normalizedCard.runs![0])),
    "{{RUN_2}}": escapeHtml(runLabel(normalizedCard.runs![1])),
    "{{RUN_3}}": escapeHtml(runLabel(normalizedCard.runs![2])),
    "{{ERROR_SIGNATURE}}": escapeHtml(errorSignature),
    "{{STACK_MATCH}}":
      normalizedCard.stackInsideProjectCode === null
        ? "Unavailable"
        : normalizedCard.stackInsideProjectCode
          ? "Yes"
          : "No",
    "{{TEST_PATH}}": escapeHtml(requireCardField(normalizedCard, "testPath") || "Unavailable"),
    "{{TEST_HASH}}": escapeHtml(requireCardField(normalizedCard, "testHash") || "Unavailable"),
    "{{BREAKING_COMMIT}}": escapeHtml(
      requireCardField(normalizedCard, "breakingCommit") || "Unavailable",
    ),
    "{{SUSPECT_LOCATION}}": escapeHtml(
      requireCardField(normalizedCard, "suspectLocation") || "Unavailable",
    ),
    "{{SONAR_GATE}}": escapeHtml(requireCardField(normalizedCard, "sonarGate") || "Unavailable"),
    "{{PULL_REQUEST}}": normalizedCard.pullRequestUrl
      ? safeLink(normalizedCard.pullRequestUrl)
      : "Unavailable",
  };

  const rendered = Object.entries(values).reduce(
    (html, [placeholder, value]) => html.replaceAll(placeholder, value),
    template,
  );
  const withoutMockBanner = normalizedCard.mock
    ? rendered
    : rendered.replace('<div class="mock-banner">MOCK ONLY - NOT REAL BUG EVIDENCE</div>', "");
  const mainMatch = withoutMockBanner.match(/<main\b[\s\S]*?<\/main>/i);
  return mainMatch?.[0] ?? withoutMockBanner;
}

function countVerdicts(cards: ProofCardEvidence[]): Record<Verdict, number> {
  const counts: Record<Verdict, number> = {
    PROVEN: 0,
    NEEDS_CONFIRMATION: 0,
    NOT_REPRODUCED: 0,
    DUPLICATE: 0,
    BLOCKED: 0,
  };
  for (const card of cards) {
    const normalized = normalizeCard(card);
    counts[normalized.verdict]++;
  }
  return counts;
}

export function renderMorningReport(evidence: EvidenceExport, cardTemplate: string): string {
  const evidenceCards = Array.isArray(evidence.cards) ? evidence.cards : [];
  const counts = countVerdicts(evidenceCards);
  const cards = evidenceCards
    .map((card) => `<article>${renderProofCard(cardTemplate, card)}</article>`)
    .join("\n");
  const cardStyles = cardTemplate.match(/<style>([\s\S]*?)<\/style>/i)?.[1] ?? "";

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>ProofShift Morning Report</title>
    <style>
      body { margin: 0; background: #f4f7fb; color: #172033; font-family: system-ui, sans-serif; }
      main { width: min(900px, calc(100% - 32px)); margin: 32px auto; }
      .banner { background: #fff4cc; border: 1px solid #ffd666; border-radius: 10px; padding: 12px; color: #69460a; font-weight: 800; }
      .summary { display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; margin: 18px 0; }
      .metric { border: 1px solid #d8dee9; background: white; border-radius: 8px; padding: 12px; }
      .metric strong { display: block; font-size: 24px; }
      article { margin-top: 24px; }
      @media (max-width: 700px) { .summary { grid-template-columns: 1fr; } }
      ${cardStyles}
    </style>
  </head>
  <body>
    <main>
      ${evidence.mock ? '<div class="banner">MOCK ONLY - This report uses synthetic local fixtures, not real evidence.</div>' : ""}
      <h1>ProofShift Morning Report</h1>
      <p>Run: ${escapeHtml(evidence.runId)} | Generated: ${escapeHtml(evidence.generatedAt)}</p>
      <section class="summary">
        <div class="metric"><strong>${counts.PROVEN}</strong>Proven</div>
        <div class="metric"><strong>${counts.NEEDS_CONFIRMATION}</strong>Needs confirmation</div>
        <div class="metric"><strong>${counts.NOT_REPRODUCED}</strong>Not reproduced</div>
        <div class="metric"><strong>${counts.DUPLICATE}</strong>Duplicate</div>
        <div class="metric"><strong>${counts.BLOCKED}</strong>Blocked</div>
      </section>
      ${cards}
    </main>
  </body>
</html>`;
}

interface SqliteJobRow {
  id: string;
  issue_repo: string;
  issue_number: number;
  base_ref: string;
  title: string | null;
  issue_url: string | null;
  status: string;
}

interface SqliteVerdictRow {
  outcome: string;
  summary: string;
  pr_url: string | null;
}

interface SqliteEvidenceRow {
  stage: string;
  kind: string;
  key: string;
  data: string;
  file_path: string | null;
  sha256: string | null;
}

function parseSignature(signature: unknown): { errorType: string | null; errorMessage: string | null } {
  if (typeof signature !== "string" || !signature.trim()) {
    return { errorType: null, errorMessage: null };
  }
  const firstLine = signature.trim().split(/\r?\n/)[0] ?? "";
  const match = firstLine.match(/^([A-Za-z]\w*(?:Error|Exception))\s*:\s*(.+)$/);
  if (match) {
    return { errorType: match[1] ?? "Error", errorMessage: match[2] ?? firstLine };
  }
  return { errorType: "Error", errorMessage: firstLine };
}

function readBoundedOutput(rootDir: string, filePath: string | null): string | null {
  if (!filePath) return null;
  const resolvedRoot = path.resolve(rootDir);
  const resolvedFile = path.resolve(resolvedRoot, filePath);
  if (!resolvedFile.startsWith(`${resolvedRoot}${path.sep}`)) return null;
  if (!fs.existsSync(resolvedFile)) return null;
  const content = fs.readFileSync(resolvedFile, "utf8");
  return content.length > 4000 ? content.slice(-4000) : content;
}

function mapOutcome(outcome: string | undefined): Verdict {
  if (outcome === "verified") return "PROVEN";
  if (outcome === "not_reproduced") return "NOT_REPRODUCED";
  if (outcome === "fix_failed") return "NEEDS_CONFIRMATION";
  return "BLOCKED";
}

function mapSonarGate(
  data: Record<string, unknown> | undefined,
  outcome: string | undefined,
): ProofCardEvidence["sonarGate"] {
  const status = data?.status;
  if (status === "OK") return "PASSED";
  if (status === "ERROR" || status === "WARN") return "FAILED";
  if (status === "NONE" || outcome === "incomplete") return "BLOCKED";
  return null;
}

/** Reads Person 1's SQLite store strictly read-only and maps jobs into Morning Report cards. */
export function loadEvidenceFromSqlite(
  dbPath: string,
  rootDir = path.resolve(path.dirname(dbPath), ".."),
): EvidenceExport {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const latestRun = db
      .prepare("SELECT id FROM runs ORDER BY started_at DESC LIMIT 1")
      .get() as { id?: string } | undefined;
    const jobs = db
      .prepare(
        "SELECT id, issue_repo, issue_number, base_ref, title, issue_url, status FROM jobs ORDER BY created_at, id",
      )
      .all() as unknown as SqliteJobRow[];

    const verdictStmt = db.prepare(
      "SELECT outcome, summary, pr_url FROM verdicts WHERE job_id = ?",
    );
    const evidenceStmt = db.prepare(
      "SELECT stage, kind, key, data, file_path, sha256 FROM evidence WHERE job_id = ? ORDER BY id",
    );

    const cards: ProofCardEvidence[] = jobs.map((job) => {
      const verdictRow = verdictStmt.get(job.id) as unknown as SqliteVerdictRow | undefined;
      const evidenceRows = evidenceStmt.all(job.id) as unknown as SqliteEvidenceRow[];

      const byKind = (kind: string) =>
        evidenceRows.filter((row) => row.kind === kind).map((row) => ({
          row,
          data: JSON.parse(row.data) as Record<string, unknown>,
        }));

      const failingTests = byKind("failing_test");
      const winningTest = failingTests.at(-1);
      const winningAttempt =
        typeof winningTest?.data.attempt === "number" ? winningTest.data.attempt : null;

      const allReproRuns = byKind("reproduction_run");
      const reproRunsForAttempt =
        winningAttempt !== null
          ? allReproRuns.filter((entry) => entry.data.attempt === winningAttempt)
          : allReproRuns.slice(-3);

      const runs: TestRunEvidence[] = reproRunsForAttempt.slice(0, 3).map((entry) => {
        const passed = entry.data.passed === true;
        const exitCode =
          typeof entry.data.exitCode === "number" && Number.isInteger(entry.data.exitCode)
            ? entry.data.exitCode
            : null;
        return {
          status: passed ? "pass" : exitCode === null ? "error" : "fail",
          exitCode,
          output: readBoundedOutput(rootDir, entry.row.file_path),
        };
      });

      const fallbackSignature =
        winningTest?.data.signature ??
        byKind("tirion_session")
          .map((entry) => entry.data.signature)
          .find((value) => typeof value === "string");
      const { errorType, errorMessage } = parseSignature(fallbackSignature);

      const qualityGate = byKind("quality_gate").at(-1);
      const pullRequest = byKind("pull_request").at(-1);
      const baseline = byKind("baseline").at(-1);
      const patch = byKind("patch").at(-1);
      const verifyTarget = byKind("verification_run").find((entry) => entry.data.scope === "failing_test");
      const verifySuite = byKind("verification_run").find((entry) => entry.data.scope === "full_suite");
      const verdict = mapOutcome(verdictRow?.outcome);
      const prUrl =
        verdictRow?.pr_url ??
        (typeof pullRequest?.data.url === "string" ? pullRequest.data.url : null);

      const firstOutput = runs[0]?.output ?? "";
      const stackMatch = firstOutput.match(/[❯>]\s*(?:\S+\s+)?((?:src|lib|packages)\/[^\s):]+:\d+:\d+)/);
      const hasProjectStackFrame = stackMatch ? !stackMatch[1]?.includes("node_modules") : null;
      const patchFiles = Array.isArray(patch?.data.files)
        ? patch.data.files.filter((file): file is string => typeof file === "string")
        : [];
      const baseCommit =
        typeof winningTest?.data.commit === "string"
          ? winningTest.data.commit.slice(0, 10)
          : typeof baseline?.data.commit === "string"
            ? baseline.data.commit.slice(0, 10)
            : job.base_ref;
      const suspectLocation =
        patchFiles.length > 0
          ? patchFiles.join(", ")
          : stackMatch?.[1] ?? null;

      const verifyNote =
        verifyTarget?.data.passed === true && verifySuite?.data.passed === true
          ? " Clean-clone verification: failing test PASS, full suite PASS."
          : "";

      return {
        id: job.id,
        title: job.title ?? `Issue #${job.issue_number}`,
        issueReference: `${job.issue_repo}#${job.issue_number}`,
        issueUrl: job.issue_url,
        verdict,
        summary: `${verdictRow?.summary ?? `Job status is ${job.status}; no final verdict recorded yet.`}${verifyNote}`,
        runs,
        errorType,
        errorMessage,
        stackInsideProjectCode: hasProjectStackFrame,
        testPath:
          typeof winningTest?.data.path === "string" ? winningTest.data.path : null,
        testHash: winningTest?.row.sha256 ?? null,
        breakingCommit: baseCommit,
        suspectLocation,
        sonarGate: mapSonarGate(qualityGate?.data, verdictRow?.outcome),
        pullRequestUrl: prUrl,
        duplicateOf: null,
        blockedReason:
          verdict === "BLOCKED"
            ? (verdictRow?.summary ?? `Job status: ${job.status}`)
            : null,
        mock: false,
      };
    });

    return {
      runId: latestRun?.id ?? (jobs.length > 0 ? `manual (${jobs.length} job${jobs.length === 1 ? "" : "s"})` : "NO-RUNS-YET"),
      generatedAt: new Date().toISOString(),
      cards,
      mock: false,
    };
  } finally {
    db.close();
  }
}

export function loadEvidence(inputPath: string): EvidenceExport {
  const lower = inputPath.toLowerCase();
  if (lower.endsWith(".db") || lower.endsWith(".sqlite") || lower.endsWith(".sqlite3")) {
    return loadEvidenceFromSqlite(inputPath);
  }
  return JSON.parse(fs.readFileSync(inputPath, "utf8")) as EvidenceExport;
}

function main(): void {
  const [inputArg, outputArg] = process.argv.slice(2);
  if (!inputArg || !outputArg) {
    throw new Error(
      "Usage: node scripts/generate-report.ts <evidence.json|data/proofshift.db> <output.html>",
    );
  }

  const inputPath = path.resolve(inputArg);
  const outputPath = path.resolve(outputArg);
  const templatePath = path.resolve("templates/proof-card.html");

  const evidence = loadEvidence(inputPath);
  const template = fs.readFileSync(templatePath, "utf8");
  const report = renderMorningReport(evidence, template);

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, report);
  console.log(`Generated ${outputPath}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main();
}
