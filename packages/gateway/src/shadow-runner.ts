import type { AgentConfig, RunOutcome } from "./types";
import { runObjectiveChecks, type BoxLike, type ObjectiveOpts } from "./objective-runner";

export interface ShadowBox extends BoxLike {
  agent: {
    run(o: { prompt: string; timeout?: number }): Promise<{ status: string; result: string; cost: { totalUsd: number } }>;
  };
}

export type ShadowBoxFactory = (candidate: AgentConfig) => Promise<ShadowBox>;

export interface ShadowArgs {
  prompt: string;
  candidate: AgentConfig;
  boxFactory: ShadowBoxFactory;
  objectiveOpts?: ObjectiveOpts;
  now?: () => number;
}

/** Fork the start snapshot into a candidate Box, run the candidate agent, score objectively. */
export async function runShadow(args: ShadowArgs): Promise<RunOutcome> {
  const now = args.now ?? Date.now;
  const box = await args.boxFactory(args.candidate);
  const start = now();
  const run = await box.agent.run({ prompt: args.prompt });
  const latencyMs = now() - start;
  const objective = await runObjectiveChecks(box, args.objectiveOpts);
  return {
    config: args.candidate,
    result: run.result,
    costUsd: run.cost.totalUsd,
    latencyMs,
    objective,
  };
}
