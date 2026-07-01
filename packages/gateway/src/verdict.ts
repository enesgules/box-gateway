import type { AgentConfig, CandidateResult, TaskRecord } from "./types";

export interface VerdictThresholds {
  minTasks: number;
  winRate: number;
  maxCostDeltaUsd: number;   // candidate mean cost may exceed current by at most this
  maxSpeedDeltaMs: number;   // candidate mean latency may exceed current by at most this
}

export const DEFAULT_THRESHOLDS: VerdictThresholds = {
  minTasks: 3,
  winRate: 0.6,
  maxCostDeltaUsd: 0.5,
  maxSpeedDeltaMs: 30_000,
};

export interface Verdict {
  candidate: AgentConfig;
  tasks: number;
  winRate: number;
  meanCostDeltaUsd: number;
  meanSpeedDeltaMs: number;
  regressions: number;
  safe: boolean;
  blockers: string[];
}

export function sameConfig(a: AgentConfig, b: AgentConfig): boolean {
  return a.harness === b.harness && a.model === b.model;
}

export function computeVerdict(
  records: TaskRecord[],
  candidate: AgentConfig,
  thresholds: VerdictThresholds = DEFAULT_THRESHOLDS,
): Verdict {
  const entries: { record: TaskRecord; cand: CandidateResult }[] = [];
  for (const record of records) {
    const cand = record.candidates.find((c) => sameConfig(c.outcome.config, candidate));
    if (cand) entries.push({ record, cand });
  }

  const tasks = entries.length;
  const wins = entries.filter((e) => e.cand.eval.winner === "candidate").length;
  const regressions = entries.filter((e) => e.cand.eval.objectiveRegression).length;
  const winRate = tasks === 0 ? 0 : wins / tasks;
  const meanCostDeltaUsd = tasks === 0 ? 0
    : entries.reduce((s, e) => s + (e.cand.outcome.costUsd - e.record.current.costUsd), 0) / tasks;
  const meanSpeedDeltaMs = tasks === 0 ? 0
    : entries.reduce((s, e) => s + (e.cand.outcome.latencyMs - e.record.current.latencyMs), 0) / tasks;

  const blockers: string[] = [];
  if (tasks < thresholds.minTasks) blockers.push(`only ${tasks}/${thresholds.minTasks} tasks evaluated`);
  if (regressions > 0) blockers.push(`${regressions} objective regression(s)`);
  if (winRate < thresholds.winRate) {
    blockers.push(`win-rate ${(winRate * 100).toFixed(0)}% < ${(thresholds.winRate * 100).toFixed(0)}%`);
  }
  if (meanCostDeltaUsd > thresholds.maxCostDeltaUsd) blockers.push(`cost +$${meanCostDeltaUsd.toFixed(2)}/task`);
  if (meanSpeedDeltaMs > thresholds.maxSpeedDeltaMs) blockers.push(`slower by ${Math.round(meanSpeedDeltaMs)}ms/task`);

  return {
    candidate, tasks, winRate, meanCostDeltaUsd, meanSpeedDeltaMs, regressions,
    safe: blockers.length === 0, blockers,
  };
}
