import { describe, expect, test, vi } from "vitest";
import { Gateway } from "../src/gateway";
import { Store, type RedisLike } from "../src/store";
import type { Judge } from "../src/judge";
import type { AgentConfig, RunOutcome } from "../src/types";
import type { ShadowBox } from "../src/shadow-runner";

const CURRENT: AgentConfig = { harness: "claude-code", model: "anthropic/claude-sonnet-4-5" };
const CAND: AgentConfig = { harness: "codex", model: "openai/gpt-5-codex" };

class FakeRedis implements RedisLike {
  strings = new Map<string, unknown>(); lists = new Map<string, unknown[]>();
  async set(k: string, v: unknown) { this.strings.set(k, v); return "OK"; }
  async get<T>(k: string) { return (this.strings.get(k) as T) ?? null; }
  async lpush(k: string, ...v: unknown[]) { const l = this.lists.get(k) ?? []; l.unshift(...v); this.lists.set(k, l); return l.length; }
  async lrange<T>(k: string, s: number, e: number) { const l = (this.lists.get(k) ?? []) as T[]; return l.slice(s, e === -1 ? l.length : e + 1); }
}

// A fake Box: agent.run returns a fixed result; objective ladder passes.
function fakeBox(result: string): ShadowBox {
  return {
    agent: { run: vi.fn(async () => ({ status: "completed", result, cost: { totalUsd: 0.5 } })) },
    exec: { command: vi.fn(async () => ({ exitCode: 0, result: "" })) },
    git: { diff: vi.fn(async () => "diff --git a b\n+change"), exec: vi.fn(async () => ({ output: "" })) },
  };
}

const judgePrefersCandidate: Judge = async () => ({ prefersCandidate: true, rationale: "cand better" });

describe("Gateway", () => {
  test("run returns the current agent result immediately", async () => {
    const store = new Store(new FakeRedis());
    await store.setRouting({ active: CURRENT, candidates: [CAND] });
    const gw = new Gateway({
      currentBox: fakeBox("CURRENT RESULT"),
      store, judge: judgePrefersCandidate,
      boxFactory: async () => fakeBox("CANDIDATE RESULT"),
      now: () => 0, genId: () => "task-1",
    });
    const out = await gw.run({ prompt: "fix the bug" });
    expect(out.result).toBe("CURRENT RESULT");
  });

  test("shadow persists one record with a scored candidate", async () => {
    const store = new Store(new FakeRedis());
    await store.setRouting({ active: CURRENT, candidates: [CAND] });
    let t = 0;
    const gw = new Gateway({
      currentBox: fakeBox("CUR"), store, judge: judgePrefersCandidate,
      boxFactory: async () => fakeBox("CAND"),
      now: () => (t += 1000), genId: () => "task-1",
    });
    const current: RunOutcome = {
      config: CURRENT, result: "CUR", costUsd: 1, latencyMs: 2000,
      objective: { rung: "no-regression", patchApplies: true, built: true, regressionOk: true },
    };
    const record = await gw.shadow("fix the bug", current);
    expect(record.id).toBe("task-1");
    expect(record.candidates).toHaveLength(1);
    expect(record.candidates[0].outcome.config).toEqual(CAND);
    expect(record.candidates[0].eval.winner).toBe("candidate");

    const persisted = await store.listRecords();
    expect(persisted).toHaveLength(1);
    expect(persisted[0].id).toBe("task-1");
  });

  test("shadow fans out over multiple candidates", async () => {
    const CAND2: AgentConfig = { harness: "opencode", model: "z/opencode" };
    const store = new Store(new FakeRedis());
    await store.setRouting({ active: CURRENT, candidates: [CAND, CAND2] });
    const gw = new Gateway({
      currentBox: fakeBox("CUR"), store, judge: judgePrefersCandidate,
      boxFactory: async (c) => fakeBox(`CAND:${c.harness}`),
      now: () => 0, genId: () => "task-1",
    });
    const current: RunOutcome = {
      config: CURRENT, result: "CUR", costUsd: 1, latencyMs: 0,
      objective: { rung: "no-regression", patchApplies: true, built: true, regressionOk: true },
    };
    const record = await gw.shadow("p", current);
    expect(record.candidates.map((c) => c.outcome.config.harness).sort()).toEqual(["codex", "opencode"]);
  });

  test("shadow survives a single candidate failure without dropping the record", async () => {
    const CAND2: AgentConfig = { harness: "opencode", model: "z/opencode" };
    const store = new Store(new FakeRedis());
    await store.setRouting({ active: CURRENT, candidates: [CAND, CAND2] });
    const onError = vi.fn();
    const gw = new Gateway({
      currentBox: fakeBox("CUR"), store, judge: judgePrefersCandidate,
      boxFactory: async (c) => {
        if (c.harness === "opencode") throw new Error("box boom");
        return fakeBox(`CAND:${c.harness}`);
      },
      now: () => 0, genId: () => "task-1", onError,
    });
    const current: RunOutcome = {
      config: CURRENT, result: "CUR", costUsd: 1, latencyMs: 0,
      objective: { rung: "no-regression", patchApplies: true, built: true, regressionOk: true },
    };
    const record = await gw.shadow("p", current);
    expect(record.candidates).toHaveLength(1);
    expect(record.candidates[0].outcome.config.harness).toBe("codex");

    const persisted = await store.listRecords();
    expect(persisted).toHaveLength(1);
    expect(persisted[0].candidates).toHaveLength(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
