import type { EvalResult, RunOutcome } from "./types";
import { objectiveRegressed, objectiveScore } from "./objective";
import type { Judge } from "./judge";

export const WEIGHTS = { objective: 0.7, judge: 0.3 } as const;

export interface EvaluateArgs {
  prompt: string;
  current: RunOutcome;
  candidate: RunOutcome;
  judge: Judge;
}

export async function evaluate(args: EvaluateArgs): Promise<EvalResult> {
  const { prompt, current, candidate, judge } = args;

  const regression = objectiveRegressed(current.objective, candidate.objective);
  const objScore = objectiveScore(candidate.objective);

  const verdict = await judge({ prompt, current, candidate });
  const judgeScore = verdict.prefersCandidate ? 1 : 0;
  const combined = WEIGHTS.objective * objScore + WEIGHTS.judge * judgeScore;

  let winner: EvalResult["winner"];
  if (regression) {
    winner = "current";
  } else if (combined > 0.55) {
    winner = "candidate";
  } else if (combined < 0.45) {
    winner = "current";
  } else {
    winner = "tie";
  }

  return {
    objectiveScore: objScore,
    judgeScore,
    combined,
    winner,
    rationale: verdict.rationale,
    objectiveRegression: regression,
  };
}
