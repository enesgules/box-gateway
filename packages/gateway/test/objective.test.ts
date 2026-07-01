import { describe, expect, test } from "vitest";
import { deriveRung, objectiveScore, objectiveRegressed } from "../src/objective";
import type { ObjectiveSignals } from "../src/types";

const sig = (o: Partial<ObjectiveSignals>): ObjectiveSignals => ({
  rung: "none", patchApplies: false, built: false, regressionOk: false, ...o,
});

describe("deriveRung", () => {
  test("stops at the first failed rung", () => {
    expect(deriveRung({ patchApplies: false, built: false, regressionOk: false })).toBe("none");
    expect(deriveRung({ patchApplies: true, built: false, regressionOk: false })).toBe("applies");
    expect(deriveRung({ patchApplies: true, built: true, regressionOk: false })).toBe("builds");
    expect(deriveRung({ patchApplies: true, built: true, regressionOk: true })).toBe("no-regression");
    expect(deriveRung({ patchApplies: true, built: true, regressionOk: true, targetPass: true })).toBe("target-pass");
  });
  test("targetPass=false does not promote past no-regression", () => {
    expect(deriveRung({ patchApplies: true, built: true, regressionOk: true, targetPass: false })).toBe("no-regression");
  });
});

describe("objectiveScore", () => {
  test("maps each rung to an increasing score", () => {
    expect(objectiveScore(sig({ rung: "none" }))).toBe(0);
    expect(objectiveScore(sig({ rung: "applies" }))).toBe(0.25);
    expect(objectiveScore(sig({ rung: "builds" }))).toBe(0.5);
    expect(objectiveScore(sig({ rung: "no-regression" }))).toBe(0.75);
    expect(objectiveScore(sig({ rung: "target-pass" }))).toBe(1);
  });
});

describe("objectiveRegressed", () => {
  test("flags a candidate that broke a rung the current agent passed", () => {
    const current = sig({ rung: "no-regression", patchApplies: true, built: true, regressionOk: true });
    const candidateBrokeTests = sig({ rung: "builds", patchApplies: true, built: true, regressionOk: false });
    expect(objectiveRegressed(current, candidateBrokeTests)).toBe(true);
  });
  test("does not flag when candidate matches or exceeds the current agent", () => {
    const current = sig({ rung: "builds", patchApplies: true, built: true });
    const candidate = sig({ rung: "no-regression", patchApplies: true, built: true, regressionOk: true });
    expect(objectiveRegressed(current, candidate)).toBe(false);
  });
  test("flags a target-pass regression", () => {
    const current = sig({ rung: "target-pass", patchApplies: true, built: true, regressionOk: true, targetPass: true });
    const candidate = sig({ rung: "no-regression", patchApplies: true, built: true, regressionOk: true, targetPass: false });
    expect(objectiveRegressed(current, candidate)).toBe(true);
  });
});

import { signalsFromChecks } from "../src/objective-runner";

describe("signalsFromChecks", () => {
  test("derives the rung and preserves the raw booleans", () => {
    const s = signalsFromChecks({ patchApplies: true, built: true, regressionOk: false, diffLines: 12 });
    expect(s.rung).toBe("builds");
    expect(s.built).toBe(true);
    expect(s.regressionOk).toBe(false);
    expect(s.diffLines).toBe(12);
  });
  test("promotes to target-pass when the target test passes", () => {
    const s = signalsFromChecks({ patchApplies: true, built: true, regressionOk: true, targetPass: true });
    expect(s.rung).toBe("target-pass");
  });
});
