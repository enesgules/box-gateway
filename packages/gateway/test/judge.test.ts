import { describe, expect, test, vi } from "vitest";
import { createAnthropicJudge } from "../src/judge";
import type { RunOutcome } from "../src/types";

const outcome = (result: string): RunOutcome => ({
  config: { harness: "codex", model: "m" }, result, costUsd: 0, latencyMs: 0,
  objective: { rung: "no-regression", patchApplies: true, built: true, regressionOk: true },
});

// A fake Anthropic client: messages.parse returns whatever we queue, and we
// capture the prompt so we can assert the bias guards are present.
function fakeClient(parsed: { winner: "A" | "B"; rationale: string }) {
  const parse = vi.fn(async (_args: unknown) => ({ parsed_output: parsed }));
  return { client: { messages: { parse } } as any, parse };
}

describe("createAnthropicJudge", () => {
  test("maps 'A' back to candidate when candidate was shown first", async () => {
    const { client, parse } = fakeClient({ winner: "A", rationale: "cand better" });
    const judge = createAnthropicJudge(client, { sideForIndex: () => "candidate-first" });
    const v = await judge({ prompt: "p", current: outcome("CUR"), candidate: outcome("CAND") });
    expect(v.prefersCandidate).toBe(true);
    expect(v.rationale).toBe("cand better");
    // Bias guards present in the prompt.
    const sent = JSON.stringify(parse.mock.calls[0][0]);
    expect(sent.toLowerCase()).toContain("length");
    expect(sent).toContain("claude-opus-4-8");
    // No forbidden sampling params.
    expect(sent).not.toContain("temperature");
    expect(sent).not.toContain("budget_tokens");
  });

  test("maps 'A' back to current when order is flipped", async () => {
    const { client } = fakeClient({ winner: "A", rationale: "first is better" });
    const judge = createAnthropicJudge(client, { sideForIndex: () => "current-first" });
    const v = await judge({ prompt: "p", current: outcome("CUR"), candidate: outcome("CAND") });
    expect(v.prefersCandidate).toBe(false);
  });

  test("winner 'B' with candidate-first means current wins", async () => {
    const { client } = fakeClient({ winner: "B", rationale: "second is better" });
    const judge = createAnthropicJudge(client, { sideForIndex: () => "candidate-first" });
    const v = await judge({ prompt: "p", current: outcome("CUR"), candidate: outcome("CAND") });
    expect(v.prefersCandidate).toBe(false);
  });
});
