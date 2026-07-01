import { beforeEach, describe, expect, test } from "vitest";
import { Store } from "../src/store";
import type { RedisLike } from "../src/store";
import type { RoutingConfig, TaskRecord } from "../src/types";

// In-memory RedisLike that mimics @upstash/redis auto-serialization (stores the
// actual object, lpush prepends).
class FakeRedis implements RedisLike {
  strings = new Map<string, unknown>();
  lists = new Map<string, unknown[]>();
  async set(k: string, v: unknown) { this.strings.set(k, v); return "OK"; }
  async get<T>(k: string) { return (this.strings.get(k) as T) ?? null; }
  async lpush(k: string, ...v: unknown[]) {
    const list = this.lists.get(k) ?? [];
    list.unshift(...v);
    this.lists.set(k, list);
    return list.length;
  }
  async lrange<T>(k: string, start: number, stop: number) {
    const list = (this.lists.get(k) ?? []) as T[];
    const end = stop === -1 ? list.length : stop + 1;
    return list.slice(start, end);
  }
}

const routing: RoutingConfig = {
  active: { harness: "claude-code", model: "anthropic/claude-sonnet-4-5" },
  candidates: [{ harness: "codex", model: "openai/gpt-5-codex" }],
};
const rec = (id: string): TaskRecord => ({
  id, prompt: "p", ts: 0,
  current: { config: routing.active, result: "", costUsd: 0, latencyMs: 0, objective: { rung: "none", patchApplies: false, built: false, regressionOk: false } },
  candidates: [],
});

describe("Store", () => {
  let store: Store;
  let redis: FakeRedis;
  beforeEach(() => { redis = new FakeRedis(); store = new Store(redis); });

  test("saves and lists records newest-first", async () => {
    await store.saveRecord(rec("a"));
    await store.saveRecord(rec("b"));
    const all = await store.listRecords();
    expect(all.map((r) => r.id)).toEqual(["b", "a"]);
  });

  test("listRecords respects a limit", async () => {
    await store.saveRecord(rec("a"));
    await store.saveRecord(rec("b"));
    await store.saveRecord(rec("c"));
    const two = await store.listRecords(2);
    expect(two.map((r) => r.id)).toEqual(["c", "b"]);
  });

  test("round-trips routing config", async () => {
    expect(await store.getRouting()).toBeNull();
    await store.setRouting(routing);
    expect(await store.getRouting()).toEqual(routing);
  });

  test("namespaces keys with the prefix", async () => {
    const s2 = new Store(redis, { prefix: "demo" });
    await s2.setRouting(routing);
    expect(redis.strings.has("demo:routing")).toBe(true);
  });
});
