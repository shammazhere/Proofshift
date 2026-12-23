import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import { exec } from "./exec.ts";

export interface TirionSession {
  task: string;
  output: string;
  durationMs: number;
}

const TASK_FILE = ".proofshift/TASK.md";

export interface TirionOptions {
  /** For the investigator: Tirion's completion-recovery check exits 1 when a deliberately failing repro test fails. */
  allowFailingCheck?: boolean;
}

/**
 * Hands one task to Tirion in `dir`. The task goes in a git-ignored file and the prompt only points
 * to it, so issue text (written by strangers) never reaches a command line.
 */
export async function runTirion(config: Config, dir: string, task: string, options: TirionOptions = {}): Promise<TirionSession> {
  mkdirSync(join(dir, ".proofshift"), { recursive: true });
  writeFileSync(join(dir, TASK_FILE), task);
  try {
    const prompt = `Read ${TASK_FILE} in the current folder and carry out the task it describes.`;
    const result = await exec(config.tirion.bin, [...config.tirion.args, "--prompt", prompt], {
      cwd: dir,
      timeoutMs: config.tirion.timeoutMs
    });
    if (result.timedOut) throw new Error(`Tirion timed out after ${config.tirion.timeoutMs / 60_000} minutes`);
    const expectedFailingCheck = options.allowFailingCheck && result.exitCode === 1 && /Completion recovery stopped: the check .* still fails/i.test(result.output);
    if (result.exitCode !== 0 && !expectedFailingCheck) throw new Error(`Tirion exited with ${result.exitCode}: ${result.output.trim().slice(-1500)}`);
    return { task, output: result.output, durationMs: result.durationMs };
  } finally {
    rmSync(join(dir, ".proofshift"), { recursive: true, force: true });
  }
}
