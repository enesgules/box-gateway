import { describe, expect, test } from "vitest";
import { Box, Agent } from "@upstash/box";
import { runShadow } from "../src/shadow-runner";
import { createFromSnapshotFactory } from "../src/box-factory";
import type { AgentConfig } from "../src/types";

const RUN = process.env.RUN_BOX_IT === "1";

describe.runIf(RUN)("Box integration (flag-gated: RUN_BOX_IT=1)", () => {
  test("forks a snapshot, runs a candidate, scores the ladder", async () => {
    // Set up a current box with a small git repo, snapshot the start state.
    const current = await Box.create({
      runtime: "node",
      agent: { harness: Agent.ClaudeCode, model: "anthropic/claude-sonnet-4-5", apiKey: process.env.ANTHROPIC_API_KEY! },
    });
    await current.git.clone({ repo: process.env.IT_REPO!, branch: "main" });
    await current.cd(process.env.IT_REPO_DIR!);
    await current.exec.command("npm install");
    const snap = await current.snapshot({ name: "it-start" });

    const candidate: AgentConfig = { harness: "codex", model: "openai/gpt-5-codex" };
    const outcome = await runShadow({
      prompt: "Add a no-op exported function `noop` to the entry file and keep the build green.",
      candidate,
      boxFactory: createFromSnapshotFactory(snap.id),
      objectiveOpts: { testPathspec: "**/*.test.*" },
    });

    expect(outcome.config).toEqual(candidate);
    expect(["applies", "builds", "no-regression", "target-pass"]).toContain(outcome.objective.rung);
    await current.delete();
  }, 600_000);
});
