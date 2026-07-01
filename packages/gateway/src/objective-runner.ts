import type { ObjectiveSignals } from "./types";
import { deriveRung } from "./objective";

export interface BoxLike {
  exec: { command(cmd: string): Promise<{ exitCode: number | null; result: string }> };
  git: {
    diff(): Promise<string>;
    exec(o: { args: string[] }): Promise<{ output: string }>;
  };
}

export interface ObjectiveOpts {
  buildCmd?: string;     // default "npm run build"
  testCmd?: string;      // default "npm test"
  testPathspec?: string; // git pathspec for test files to restore, e.g. "'**/*.test.ts'"
}

interface Checks {
  patchApplies: boolean;
  built: boolean;
  regressionOk: boolean;
  targetPass?: boolean;
  diffLines?: number;
}

/** Pure: turn raw ladder booleans into ObjectiveSignals with a derived rung. */
export function signalsFromChecks(checks: Checks): ObjectiveSignals {
  return {
    rung: deriveRung(checks),
    patchApplies: checks.patchApplies,
    built: checks.built,
    regressionOk: checks.regressionOk,
    targetPass: checks.targetPass,
    diffLines: checks.diffLines,
  };
}

/**
 * Runs the cheapest-first objective ladder inside a Box after an agent finished.
 * Restores test files from git before grading (anti-tamper) so a candidate that
 * edited tests can't inflate its score.
 */
export async function runObjectiveChecks(box: BoxLike, opts: ObjectiveOpts = {}): Promise<ObjectiveSignals> {
  const buildCmd = opts.buildCmd ?? "npm run build";
  const testCmd = opts.testCmd ?? "npm test";
  const testPathspec = opts.testPathspec;

  // 1. patch applies — did the agent produce a coherent diff?
  const diff = await box.git.diff();
  const diffLines = diff ? diff.split("\n").length : 0;
  const patchApplies = diff.trim().length > 0 && !diff.includes("<<<<<<<");
  if (!patchApplies) return signalsFromChecks({ patchApplies: false, built: false, regressionOk: false, diffLines });

  // 2. builds
  const build = await box.exec.command(buildCmd);
  const built = build.exitCode === 0;
  if (!built) return signalsFromChecks({ patchApplies: true, built: false, regressionOk: false, diffLines });

  // Anti-tamper: restore test files to their committed state before grading.
  if (testPathspec) {
    await box.git.exec({ args: ["checkout", "--", testPathspec] });
  }

  // 3. no regression — pre-existing suite still green
  const test = await box.exec.command(testCmd);
  const regressionOk = test.exitCode === 0;

  // targetPass is left undefined in the POC (single suite covers both roles).
  return signalsFromChecks({ patchApplies: true, built: true, regressionOk, diffLines });
}
