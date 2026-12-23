import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

import {
  loadEvidence,
  loadEvidenceFromSqlite,
  normalizeCard,
  renderMorningReport,
  renderProofCard,
  type EvidenceExport,
  type ProofCardEvidence,
  type Verdict,
} from "../scripts/generate-report.ts";
import { Store } from "../src/lib/db.ts";

const template = fs.readFileSync(
  new URL("../templates/proof-card.html", import.meta.url),
  "utf8",
);

function card(overrides: Partial<ProofCardEvidence> = {}): ProofCardEvidence {
  return {
    id: "TEST-001",
    title: "Test issue",
    issueReference: "TEST issue",
    issueUrl: null,
    verdict: "NOT_REPRODUCED",
    summary: "Test summary",
    runs: [
      { status: "not_run", exitCode: null, output: null },
      { status: "not_run", exitCode: null, output: null },
      { status: "not_run", exitCode: null, output: null },
    ],
    errorType: null,
    errorMessage: null,
    stackInsideProjectCode: null,
    testPath: null,
    testHash: null,
    breakingCommit: null,
    suspectLocation: null,
    sonarGate: null,
    pullRequestUrl: null,
    duplicateOf: null,
    blockedReason: null,
    mock: false,
    ...overrides,
  };
}

test("valid mock evidence renders with a clear mock banner", () => {
  const evidence = JSON.parse(
    fs.readFileSync(new URL("../fixtures/mock-evidence.json", import.meta.url), "utf8"),
  ) as EvidenceExport;
  const report = renderMorningReport(evidence, template);

  expect(report).toMatch(/MOCK ONLY/);
  expect(report).toMatch(/MOCK-RUN-ONLY/);
  expect(report).toMatch(/Synthetic proven issue/);
});

test("all verdict types render in the Morning Report", () => {
  const verdicts: Verdict[] = [
    "PROVEN",
    "NEEDS_CONFIRMATION",
    "NOT_REPRODUCED",
    "DUPLICATE",
    "BLOCKED",
  ];
  const evidence: EvidenceExport = {
    runId: "MOCK-ALL-VERDICTS",
    generatedAt: "MOCK",
    mock: true,
    cards: verdicts.map((verdict, index) =>
      card({ id: `MOCK-${index}`, title: `MOCK ${verdict}`, verdict, mock: true }),
    ),
  };

  const report = renderMorningReport(evidence, template);
  for (const verdict of verdicts) {
    expect(report).toContain(verdict.replaceAll("_", " "));
  }
  expect(report).toMatch(/MOCK ONLY/);
});

test("null runs are normalized to three unavailable runs", () => {
  const normalized = normalizeCard(card({ runs: null }));
  expect(normalized.runs?.map((run) => run.status)).toEqual(["not_run", "not_run", "not_run"]);
});

test("missing runs are normalized to three unavailable runs", () => {
  const input = card();
  delete (input as Partial<ProofCardEvidence>).runs;
  const normalized = normalizeCard(input);
  expect(normalized.runs?.length).toBe(3);
  expect(normalized.runs?.every((run) => run.status === "not_run")).toBe(true);
});

test("empty runs are normalized to three unavailable runs", () => {
  const normalized = normalizeCard(card({ runs: [] }));
  expect(normalized.runs?.length).toBe(3);
  expect(normalized.runs?.every((run) => run.status === "not_run")).toBe(true);
});

test("fewer than three runs are padded", () => {
  const normalized = normalizeCard(
    card({
      runs: [{ status: "fail", exitCode: 1, output: "failure" }],
    }),
  );
  expect(normalized.runs?.length).toBe(3);
  expect(normalized.runs?.[0]?.status).toBe("fail");
  expect(normalized.runs?.[1]?.status).toBe("not_run");
  expect(normalized.runs?.[2]?.status).toBe("not_run");
});

test("malformed run entries are normalized safely", () => {
  const malformed = card();
  (malformed as unknown as { runs: unknown[] }).runs = [
    null,
    "not a run",
    { status: "unexpected", exitCode: "one", output: 42 },
  ];
  const normalized = normalizeCard(malformed);
  expect(normalized.runs?.every((run) => run.status === "not_run")).toBe(true);
  expect(normalized.runs?.every((run) => run.exitCode === null)).toBe(true);
  expect(normalized.runs?.every((run) => run.output === null)).toBe(true);
});

test("failed test results remain visible", () => {
  const html = renderProofCard(
    template,
    card({
      verdict: "NEEDS_CONFIRMATION",
      runs: [
        { status: "fail", exitCode: 1, output: "failure" },
        { status: "fail", exitCode: 1, output: "failure" },
        { status: "fail", exitCode: 1, output: "failure" },
      ],
    }),
  );
  expect((html.match(/Run [123]: FAIL/g) ?? []).length).toBe(3);
});

test("incomplete real PROVEN evidence is changed to BLOCKED", () => {
  const normalized = normalizeCard(
    card({
      verdict: "PROVEN",
      mock: false,
      runs: null,
    }),
  );
  expect(normalized.verdict).toBe("BLOCKED");
  expect(normalized.summary).toMatch(/not Proven/i);
});

test("mock PROVEN evidence remains permitted for preview", () => {
  const normalized = normalizeCard(
    card({
      verdict: "PROVEN",
      mock: true,
      runs: null,
    }),
  );
  expect(normalized.verdict).toBe("PROVEN");
});

test("missing SonarQube result renders unavailable", () => {
  const html = renderProofCard(template, card({ verdict: "BLOCKED", sonarGate: null }));
  expect(html).toMatch(/Sonar gate[\s\S]*Unavailable/);
});

test("untrusted title and issue text are HTML escaped", () => {
  const html = renderProofCard(
    template,
    card({
      title: "<script>alert('title')</script>",
      issueReference: "<img src=x onerror=alert(1)>",
    }),
  );
  expect(html).not.toContain("<script>alert");
  expect(html).not.toContain("<img src=x");
  expect(html).toContain("&lt;script&gt;");
});

test("missing evidence cards produce an empty honest report", () => {
  const evidence: EvidenceExport = {
    runId: "MOCK-MISSING-CARDS",
    generatedAt: "MOCK",
    mock: true,
    cards: null,
  };
  const report = renderMorningReport(evidence, template);
  expect(report).toMatch(/MOCK ONLY/);
  expect(report).not.toContain("<article>");
});

test("unknown verdict values are converted to BLOCKED", () => {
  const unknown = card({ verdict: "UNKNOWN" as Verdict });
  const normalized = normalizeCard(unknown);
  expect(normalized.verdict).toBe("BLOCKED");
  expect(normalized.blockedReason).toBe("Unknown verdict value");
});

test("loads real evidence from Person 1 SQLite store without mock banner", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "proofshift-report-"));
  const dbPath = path.join(tmpDir, "data", "proofshift.db");
  const evidenceDir = path.join(tmpDir, "evidence");
  const store = new Store({ dbPath, rootDir: tmpDir, evidenceDir });

  try {
    store.startRun("shift-2026-12-23", "runs/shift.log", null);

    const { job: verified } = store.enqueue("owner/repo", 209, "main");
    store.setJobIssue(verified.id, "Crash on empty input", "https://github.com/owner/repo/issues/209");
    store.setJobStatus(verified.id, "done");
    for (let run = 1; run <= 3; run++) {
      store.saveEvidence({
        jobId: verified.id,
        stage: "reproduce",
        kind: "reproduction_run",
        key: `reproduce-1-run-${run}`,
        data: { attempt: 1, run, passed: false, exitCode: 1 },
        file: { name: `reproduce-1-run-${run}.log`, content: "TypeError: Cannot read properties of undefined" },
      });
    }
    store.saveEvidence({
      jobId: verified.id,
      stage: "reproduce",
      kind: "failing_test",
      key: "failing-test",
      data: { path: "test/proofshift-issue-209.test.ts", attempt: 1, signature: "TypeError: Cannot read properties of undefined" },
      file: { name: "failing-test.test.ts", content: "test('repro', () => {});" },
    });
    store.saveEvidence({
      jobId: verified.id,
      stage: "verify_quality",
      kind: "quality_gate",
      key: "quality-gate",
      data: { passed: true, status: "OK", dashboardUrl: "https://sonarcloud.io/project/overview?id=test" },
    });
    store.setVerdict(verified.id, "verified", "Reproduced, fixed, and verified.", "https://github.com/owner/repo/pull/42");

    const { job: gateFailed } = store.enqueue("owner/repo", 210, "main");
    store.setJobIssue(gateFailed.id, "Gate failure", "https://github.com/owner/repo/issues/210");
    store.setJobStatus(gateFailed.id, "done");
    store.saveEvidence({
      jobId: gateFailed.id,
      stage: "verify_quality",
      kind: "quality_gate",
      key: "quality-gate",
      data: { passed: false, status: "ERROR" },
    });
    store.setVerdict(gateFailed.id, "gate_failed", "Tests passed, but SonarQube failed.");

    const { job: notReproduced } = store.enqueue("owner/repo", 211, "main");
    store.setJobStatus(notReproduced.id, "done");
    store.setVerdict(notReproduced.id, "not_reproduced", "Could not reproduce.");

    const { job: fixFailed } = store.enqueue("owner/repo", 212, "main");
    store.setJobStatus(fixFailed.id, "done");
    store.setVerdict(fixFailed.id, "fix_failed", "Reproduced, no candidate fix passed.");

    store.endRun("shift-2026-12-23", "finished");
  } finally {
    store.close();
  }

  try {
    const exported = loadEvidenceFromSqlite(dbPath, tmpDir);
    expect(exported.mock).toBe(false);
    expect(exported.runId).toBe("shift-2026-12-23");
    expect(exported.cards).toHaveLength(4);

    const report = renderMorningReport(loadEvidence(dbPath), template);
    expect(report).not.toContain("MOCK ONLY");
    expect(report).toContain("Crash on empty input");
    expect(report).toContain("https://github.com/owner/repo/pull/42");
    expect(report).toContain("TypeError: Cannot read properties of undefined");
    expect(report).toContain("PASSED");
    expect(report).toContain("FAILED");
    expect(report).toContain("NEEDS CONFIRMATION");
    expect(report).toContain("NOT REPRODUCED");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
