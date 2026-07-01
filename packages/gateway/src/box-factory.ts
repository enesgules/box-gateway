import { Box, Agent } from "@upstash/box";
import type { Harness } from "./types";
import type { ShadowBox, ShadowBoxFactory } from "./shadow-runner";

export function harnessEnum(h: Harness): Agent {
  switch (h) {
    case "claude-code": return Agent.ClaudeCode;
    case "codex": return Agent.Codex;
    case "opencode": return Agent.OpenCode;
  }
}

export function apiKeyForHarness(h: Harness): string {
  const key = h === "claude-code" ? process.env.ANTHROPIC_API_KEY
    : h === "codex" ? process.env.OPENAI_API_KEY
    : process.env.OPENCODE_API_KEY;
  if (!key) throw new Error(`missing API key for harness ${h}`);
  return key;
}

/**
 * Default demo factory: fork the start snapshot into a fresh box per candidate.
 * See shadow-runner Risk note — if fromSnapshot cannot override the harness,
 * swap this for a fresh Box.create + repo re-clone at the recorded commit.
 */
export function createFromSnapshotFactory(snapshotId: string): ShadowBoxFactory {
  return async (candidate) => {
    const box = await Box.fromSnapshot(snapshotId, {
      agent: {
        harness: harnessEnum(candidate.harness),
        model: candidate.model,
        apiKey: apiKeyForHarness(candidate.harness),
      },
    } as any);
    return box as unknown as ShadowBox;
  };
}
