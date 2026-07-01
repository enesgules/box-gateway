import type { ObjectiveSignals, Rung } from "./types";

const RUNG_SCORE: Record<Rung, number> = {
  "none": 0,
  "applies": 0.25,
  "builds": 0.5,
  "no-regression": 0.75,
  "target-pass": 1,
};

const RUNG_ORDER: Rung[] = ["none", "applies", "builds", "no-regression", "target-pass"];

export function deriveRung(
  s: Pick<ObjectiveSignals, "patchApplies" | "built" | "regressionOk" | "targetPass">,
): Rung {
  if (!s.patchApplies) return "none";
  if (!s.built) return "applies";
  if (!s.regressionOk) return "builds";
  if (s.targetPass === true) return "target-pass";
  return "no-regression";
}

export function objectiveScore(signals: ObjectiveSignals): number {
  return RUNG_SCORE[signals.rung];
}

export function objectiveRegressed(
  current: ObjectiveSignals,
  candidate: ObjectiveSignals,
): boolean {
  if (current.built && !candidate.built) return true;
  if (current.regressionOk && !candidate.regressionOk) return true;
  if (current.targetPass === true && candidate.targetPass === false) return true;
  // General ladder drop below the current agent also counts as a regression.
  return RUNG_ORDER.indexOf(candidate.rung) < RUNG_ORDER.indexOf(current.rung);
}
