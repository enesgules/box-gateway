import type { RunOutcome, TaskRecord, CandidateResult } from "./types";
import { Store } from "./store";
import type { Judge } from "./judge";
import { evaluate } from "./evaluator";
import { runObjectiveChecks, type ObjectiveOpts } from "./objective-runner";
import { runShadow, type ShadowBox, type ShadowBoxFactory } from "./shadow-runner";

export interface CurrentBox extends ShadowBox {}

export interface GatewayDeps {
  currentBox: CurrentBox;
  store: Store;
  judge: Judge;
  boxFactory: ShadowBoxFactory;
  objectiveOpts?: ObjectiveOpts;
  now?: () => number;
  genId?: () => string;
  onError?: (e: unknown) => void;
}

export class Gateway {
  private readonly now: () => number;
  private readonly genId: () => string;

  constructor(private readonly deps: GatewayDeps) {
    this.now = deps.now ?? Date.now;
    this.genId = deps.genId ?? (() => `task-${this.now()}-${Math.round(Math.random() * 1e6)}`);
  }

  /** Run the current agent, return its result, fire shadow evaluation in the background. */
  async run(input: { prompt: string }): Promise<{ result: string }> {
    const start = this.now();
    const run = await this.deps.currentBox.agent.run({ prompt: input.prompt });
    const latencyMs = this.now() - start;
    const objective = await runObjectiveChecks(this.deps.currentBox, this.deps.objectiveOpts);
    const routing = await this.deps.store.getRouting();
    const current: RunOutcome = {
      config: routing?.active ?? { harness: "claude-code", model: "unknown" },
      result: run.result,
      costUsd: run.cost.totalUsd,
      latencyMs,
      objective,
    };

    // Fire-and-forget; never block the prod path on the shadow.
    void this.shadow(input.prompt, current).catch((e) => this.deps.onError?.(e));

    return { result: run.result };
  }

  /** Run every configured candidate concurrently, evaluate, persist one record. */
  async shadow(prompt: string, current: RunOutcome): Promise<TaskRecord> {
    const routing = await this.deps.store.getRouting();
    const candidates = routing?.candidates ?? [];

    const settled = await Promise.all(
      candidates.map(async (candidate): Promise<CandidateResult | undefined> => {
        try {
          const outcome = await runShadow({
            prompt, candidate, boxFactory: this.deps.boxFactory,
            objectiveOpts: this.deps.objectiveOpts, now: this.now,
          });
          const evalResult = await evaluate({ prompt, current, candidate: outcome, judge: this.deps.judge });
          return { outcome, eval: evalResult };
        } catch (e) {
          this.deps.onError?.(e);
          return undefined;
        }
      }),
    );
    const results = settled.filter((r): r is CandidateResult => r !== undefined);

    const record: TaskRecord = { id: this.genId(), prompt, ts: this.now(), current, candidates: results };
    await this.deps.store.saveRecord(record);
    return record;
  }
}
