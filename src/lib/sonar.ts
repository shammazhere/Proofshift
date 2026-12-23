import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Config } from "./config.ts";
import { childEnv, execOk } from "./exec.ts";

export interface GateCondition {
  metric: string;
  status: string;
  actual: string | null;
  threshold: string | null;
}

export interface GateResult {
  /** OK is the only passing value. NONE means Sonar did not compute a gate. */
  status: string;
  conditions: GateCondition[];
  analysisId: string;
  dashboardUrl: string;
}

const SCAN_TIMEOUT_MS = 15 * 60_000;
const QUEUE_TIMEOUT_MS = 10 * 60_000;

async function api<T>(config: Config, path: string, params: Record<string, string>): Promise<T> {
  const response = await fetch(`${config.sonar.hostUrl}${path}?${new URLSearchParams(params)}`, {
    headers: { authorization: `Bearer ${config.sonar.token}` },
    signal: AbortSignal.timeout(30_000)
  });
  if (!response.ok) throw new Error(`SonarQube ${path} answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return (await response.json()) as T;
}

/** Scans `dir` and waits for the real quality gate of that exact analysis. */
export async function runQualityGate(config: Config, dir: string, branch?: string): Promise<GateResult> {
  const { hostUrl, organization, projectKey, token } = config.sonar;
  if (!token || !projectKey) throw new Error("SONAR_TOKEN and SONAR_PROJECT_KEY are required for the quality gate");

  const scratch = mkdtempSync(join(tmpdir(), "proofshift-sonar-"));
  let report: Map<string, string>;
  try {
    const reportFile = join(scratch, "report-task.txt");
    const lcovFile = join(dir, "coverage", "lcov.info");
    const properties: Record<string, string> = {
      "sonar.host.url": hostUrl,
      "sonar.projectKey": projectKey,
      "sonar.projectBaseDir": dir,
      "sonar.scanner.metadataFilePath": reportFile,
      ...(existsSync(lcovFile) ? { "sonar.javascript.lcov.reportPaths": "coverage/lcov.info", "sonar.coverage.exclusions": "**/*.test.ts,**/*.spec.ts,**/__tests__/**" } : {}),
      ...(organization ? { "sonar.organization": organization } : {}),
      ...(branch && config.sonar.analysis === "branch" ? { "sonar.branch.name": branch } : {})
    };
    // Runs from our own folder, so the target repo cannot swap in its own scanner.
    await execOk(process.execPath, [config.sonar.scannerScript, ...Object.entries(properties).map(([key, value]) => `-D${key}=${value}`)], {
      cwd: config.rootDir,
      timeoutMs: SCAN_TIMEOUT_MS,
      env: childEnv({ SONAR_TOKEN: token })
    });
    report = new Map(readFileSync(reportFile, "utf8").split(/\r?\n/).filter((line) => line.includes("=")).map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1)] as const;
    }));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  const taskId = report.get("ceTaskId");
  if (!taskId) throw new Error("The SonarQube scanner did not report a task id");
  const analysisId = await waitForAnalysis(config, taskId);
  const { projectStatus } = await api<{
    projectStatus: { status: string; conditions?: { metricKey: string; status: string; actualValue?: string; errorThreshold?: string }[] };
  }>(config, "/api/qualitygates/project_status", { analysisId });

  return {
    status: projectStatus.status,
    conditions: (projectStatus.conditions ?? []).map((item) => ({
      metric: item.metricKey,
      status: item.status,
      actual: item.actualValue ?? null,
      threshold: item.errorThreshold ?? null
    })),
    analysisId,
    dashboardUrl: report.get("dashboardUrl") ?? hostUrl
  };
}

async function waitForAnalysis(config: Config, taskId: string): Promise<string> {
  const deadline = Date.now() + QUEUE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const { task } = await api<{ task: { status: string; analysisId?: string; errorMessage?: string } }>(config, "/api/ce/task", { id: taskId });
    if (task.status === "SUCCESS" && task.analysisId) return task.analysisId;
    if (task.status === "FAILED" || task.status === "CANCELED") {
      throw new Error(`SonarQube analysis ${task.status}: ${task.errorMessage ?? "no details"}`);
    }
    await sleep(config.sonar.pollMs);
  }
  throw new Error("SonarQube did not finish the analysis in time");
}
