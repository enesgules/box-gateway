export type Harness = "claude-code" | "codex" | "opencode";

export interface AgentConfig {
  harness: Harness;
  model: string;
}

export type Rung = "none" | "applies" | "builds" | "no-regression" | "target-pass";

export interface ObjectiveSignals {
  rung: Rung;
  patchApplies: boolean;   // agent produced a coherent diff
  built: boolean;          // `npm run build` succeeded
  regressionOk: boolean;   // pre-existing suite still green (the cheap guard)
  targetPass?: boolean;    // task's target tests pass (only if the task ships one)
  diffLines?: number;
}

export interface RunOutcome {
  config: AgentConfig;
  result: string;          // agent final result text
  costUsd: number;
  latencyMs: number;
  objective: ObjectiveSignals;
}

export interface EvalResult {
  objectiveScore: number;   // 0..1, candidate's ladder score
  judgeScore: number;       // 0..1, candidate preference (1 = candidate preferred)
  combined: number;         // 0..1
  winner: "current" | "candidate" | "tie";
  rationale: string;
  objectiveRegression: boolean;
}

export interface CandidateResult {
  outcome: RunOutcome;
  eval: EvalResult;
}

export interface TaskRecord {
  id: string;
  prompt: string;
  ts: number;
  current: RunOutcome;
  candidates: CandidateResult[];
}

export interface RoutingConfig {
  active: AgentConfig;         // the current agent used in prod
  candidates: AgentConfig[];   // all candidates currently being shadowed
}
