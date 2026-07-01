import { describe, expect, test } from "vitest";
import { evaluate } from "../src/evaluator";
import type { Judge } from "../src/judge";
import type { ObjectiveSignals, RunOutcome } from "../src/types";

const sig = (o: Partial<ObjectiveSignals>): ObjectiveSignals => ({
  rung: "none", patchApplies: false, built: false, regressionOk: false, ...o,
});
const outcome = (obj: ObjectiveSignals): RunOutcome => ({
  config: { harness: "codex", model: "m" }, result: "r", costUsd: 0, latencyMs: 0, objective: obj,
});
const judgeYes: Judge = async () => ({ prefersCandidate: true, rationale: "cand" });
const judgeNo: Judge = async () => ({ prefersCandidate: false, rationale: "cur" });

describe("evaluate", () => {
  test("candidate wins when it clears the ladder and the judge prefers it", async () => {
    const current = outcome(sig({ rung: "builds", patchApplies: true, built: true }));
    const candidate = outcome(sig({ rung: "target-pass", patchApplies: true, built: true, regressionOk: true, targetPass: true }));
    const r = await evaluate({ prompt: "p", current, candidate, judge: judgeYes });
    expect(r.objectiveScore).toBe(1);
    expect(r.judgeScore).toBe(1);
    expect(r.combined).toBeCloseTo(1);
    expect(r.winner).toBe("candidate");
    expect(r.objectiveRegression).toBe(false);
    expect(r.rationale).toBe("cand");
  });

  test("objective regression forces current to win even if the judge prefers candidate", async () => {
    const current = outcome(sig({ rung: "no-regression", patchApplies: true, built: true, regressionOk: true }));
    const candidate = outcome(sig({ rung: "builds", patchApplies: true, built: true, regressionOk: false }));
    const r = await evaluate({ prompt: "p", current, candidate, judge: judgeYes });
    expect(r.objectiveRegression).toBe(true);
    expect(r.winner).toBe("current");
  });

  test("tie band when objective is middling and judge is negative", async () => {
    const current = outcome(sig({ rung: "builds", patchApplies: true, built: true }));
    const candidate = outcome(sig({ rung: "builds", patchApplies: true, built: true })); // score 0.5
    const r = await evaluate({ prompt: "p", current, candidate, judge: judgeNo });
    // combined = 0.7*0.5 + 0.3*0 = 0.35 -> current
    expect(r.combined).toBeCloseTo(0.35);
    expect(r.winner).toBe("current");
  });

  test("judge lifts a solid candidate into the win band", async () => {
    const current = outcome(sig({ rung: "no-regression", patchApplies: true, built: true, regressionOk: true }));
    const candidate = outcome(sig({ rung: "no-regression", patchApplies: true, built: true, regressionOk: true })); // 0.75
    const r = await evaluate({ prompt: "p", current, candidate, judge: judgeYes });
    // combined = 0.7*0.75 + 0.3*1 = 0.825 -> candidate
    expect(r.combined).toBeCloseTo(0.825);
    expect(r.winner).toBe("candidate");
  });

  test("tie band when no-regression candidate is rejected by judge", async () => {
    const current = outcome(sig({ rung: "no-regression", patchApplies: true, built: true, regressionOk: true }));
    const candidate = outcome(sig({ rung: "no-regression", patchApplies: true, built: true, regressionOk: true })); // 0.75
    const r = await evaluate({ prompt: "p", current, candidate, judge: judgeNo });
    // combined = 0.7*0.75 + 0.3*0 = 0.525 -> tie
    expect(r.combined).toBeCloseTo(0.525);
    expect(r.winner).toBe("tie");
    expect(r.objectiveRegression).toBe(false);
  });
});
