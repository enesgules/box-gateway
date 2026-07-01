import { describe, expect, test } from "vitest";
import { computeVerdict, DEFAULT_THRESHOLDS, sameConfig } from "../src/verdict";
import type { AgentConfig, CandidateResult, RunOutcome, TaskRecord } from "../src/types";

const CURRENT: AgentConfig = { harness: "claude-code", model: "anthropic/claude-sonnet-4-5" };
const CAND: AgentConfig = { harness: "codex", model: "openai/gpt-5-codex" };

const outcome = (config: AgentConfig, costUsd: number, latencyMs: number): RunOutcome => ({
  config, result: "", costUsd, latencyMs,
  objective: { rung: "no-regression", patchApplies: true, built: true, regressionOk: true },
});

const record = (
  winner: "current" | "candidate" | "tie",
  opts: { regression?: boolean; candCost?: number; candMs?: number } = {},
): TaskRecord => {
  const cand: CandidateResult = {
    outcome: outcome(CAND, opts.candCost ?? 0.5, opts.candMs ?? 1000),
    eval: {
      objectiveScore: 0.75, judgeScore: winner === "candidate" ? 1 : 0,
      combined: winner === "candidate" ? 0.8 : 0.2, winner,
      rationale: "", objectiveRegression: opts.regression ?? false,
    },
  };
  return { id: "t", prompt: "p", ts: 0, current: outcome(CURRENT, 1, 2000), candidates: [cand] };
};

describe("computeVerdict", () => {
  test("safe when win-rate high, no regressions, cost/speed better", () => {
    const records = [record("candidate"), record("candidate"), record("candidate")];
    const v = computeVerdict(records, CAND);
    expect(v.winRate).toBeCloseTo(1);
    expect(v.safe).toBe(true);
    expect(v.blockers).toHaveLength(0);
  });

  test("blocked by too few tasks", () => {
    const v = computeVerdict([record("candidate")], CAND);
    expect(v.safe).toBe(false);
    expect(v.blockers.some((b) => b.includes("tasks"))).toBe(true);
  });

  test("any objective regression blocks the switch", () => {
    const records = [record("candidate"), record("candidate"), record("candidate", { regression: true })];
    const v = computeVerdict(records, CAND);
    expect(v.regressions).toBe(1);
    expect(v.safe).toBe(false);
    expect(v.blockers.some((b) => b.includes("regression"))).toBe(true);
  });

  test("low win-rate blocks the switch", () => {
    const records = [record("candidate"), record("current"), record("current")];
    const v = computeVerdict(records, CAND);
    expect(v.winRate).toBeCloseTo(1 / 3);
    expect(v.safe).toBe(false);
    expect(v.blockers.some((b) => b.includes("win-rate"))).toBe(true);
  });

  test("only counts records that contain this candidate", () => {
    const other: AgentConfig = { harness: "opencode", model: "x" };
    const v = computeVerdict([record("candidate")], other);
    expect(v.tasks).toBe(0);
    expect(v.safe).toBe(false);
  });
});

test("sameConfig compares harness + model", () => {
  expect(sameConfig(CAND, { ...CAND })).toBe(true);
  expect(sameConfig(CAND, CURRENT)).toBe(false);
});

test("DEFAULT_THRESHOLDS are sane for a demo", () => {
  expect(DEFAULT_THRESHOLDS.minTasks).toBeGreaterThan(0);
  expect(DEFAULT_THRESHOLDS.winRate).toBeGreaterThan(0.5);
});
