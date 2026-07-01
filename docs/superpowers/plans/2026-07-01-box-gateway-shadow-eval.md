# box-gateway — Shadow Eval Gateway Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A TypeScript SDK + Next.js dashboard that runs your current agent in prod untouched, shadows the same coding task to one or more candidate harnesses in isolated Upstash Boxes, scores each with a hybrid objective-ladder + pairwise-judge evaluator, and shows quality/cost/speed side-by-side with a per-candidate "safe to switch?" verdict.

**Architecture:** An SDK package (`@upstash/box-gateway`) with sharply separated units — pure scoring logic (objective ladder, evaluator, verdict) that is unit-testable with fixtures and no live Box, an injectable LLM judge, a thin Upstash Redis store, a Box-touching objective-check runner and shadow runner (integration-tested behind a flag), and a `Gateway` orchestrator that ties them together. A Next.js dashboard reads records and drives the routing config (candidate selection + switch).

**Tech Stack:** TypeScript, `@upstash/box`, `@upstash/redis`, `@anthropic-ai/sdk`, `zod`, `vitest`, Next.js (App Router) + React.

## Global Constraints

- **Language/runtime:** TypeScript, Node ≥ 20, ES modules (`"type": "module"` in the gateway package).
- **Judge model:** `claude-opus-4-8` (exact string). Adaptive thinking only: `thinking: { type: "adaptive" }`. Never send `budget_tokens`, `temperature`, `top_p`, or `top_k` — they return 400 on this model.
- **Box SDK surface (verified):** `Box.create({ runtime, agent: { harness, model, apiKey } })`, `box.agent.run({ prompt, options, timeout, maxRetries })` → `{ status, result, cost: { totalUsd, inputTokens, outputTokens, computeMs } }`; `box.exec.command(cmd)` → `{ exitCode, result }`; `box.git.diff()`, `box.git.exec({ args })`; `box.snapshot({ name })` → `{ id }`; `Box.fromSnapshot(id)`. Import harness enums as `Agent.ClaudeCode | Agent.Codex | Agent.OpenCode`.
- **Redis SDK:** `@upstash/redis` auto-serializes JS objects on `set`/`get`/`lpush`/`lrange` — never `JSON.stringify` before storing.
- **Harness identifiers in our own types:** the string union `"claude-code" | "codex" | "opencode"`.
- **POC scope:** one coding task type on a git repo; single tenant; in-process background shadowing (no QStash); verdict surfaced in UI only. Objective signals dominate the judge. No judge-calibration harness (deferred — see spec §11).
- **Determinism in tests:** every unit test for scoring/verdict/evaluator uses fixtures and an injected fake judge — no live Box, no network, no `Math.random` in the asserted path.

---

## File Structure

```
box-gateway/
├── package.json                 # npm workspaces root
├── packages/gateway/
│   ├── package.json             # "@upstash/box-gateway", type: module
│   ├── tsconfig.json
│   ├── vitest.config.ts
│   ├── src/
│   │   ├── types.ts             # all shared types (Task 2)
│   │   ├── objective.ts         # ladder → score, regression check (Task 2)
│   │   ├── verdict.ts           # per-candidate safe-to-switch (Task 3)
│   │   ├── judge.ts             # pairwise LLM judge, bias-guarded (Task 4)
│   │   ├── evaluator.ts         # fuse objective + judge + guardrail (Task 5)
│   │   ├── store.ts             # Upstash Redis wrapper (Task 6)
│   │   ├── objective-runner.ts  # box.exec ladder + test restore (Task 7)
│   │   ├── shadow-runner.ts     # fromSnapshot + candidate run (Task 8)
│   │   ├── gateway.ts           # orchestrator (Task 9)
│   │   └── index.ts             # public exports (Task 9)
│   └── test/
│       ├── objective.test.ts
│       ├── verdict.test.ts
│       ├── judge.test.ts
│       ├── evaluator.test.ts
│       ├── store.test.ts
│       ├── gateway.test.ts
│       └── integration.box.test.ts   # flag-gated (Task 10)
└── apps/dashboard/              # Next.js (Task 11–12)
    ├── package.json
    ├── app/
    │   ├── page.tsx
    │   ├── api/records/route.ts
    │   └── api/routing/route.ts
    └── components/…
```

Each `src/*.ts` file has one responsibility and a small surface. Scoring files (`objective`, `verdict`, `evaluator`) are pure and hold no I/O. `judge`, `store`, `objective-runner`, `shadow-runner` each wrap exactly one external dependency behind a narrow function so consumers (and tests) can inject fakes.

---

### Task 1: Project scaffold (workspaces, TS, vitest)

**Files:**
- Create: `package.json` (root), `packages/gateway/package.json`, `packages/gateway/tsconfig.json`, `packages/gateway/vitest.config.ts`, `packages/gateway/test/smoke.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: a runnable `npm test -w @upstash/box-gateway` and a compiling TS project.

- [ ] **Step 1: Write the root workspace manifest**

Create `package.json`:
```json
{
  "name": "box-gateway-root",
  "private": true,
  "workspaces": ["packages/*", "apps/*"],
  "scripts": {
    "test": "npm run test -w @upstash/box-gateway"
  }
}
```

- [ ] **Step 2: Write the gateway package manifest**

Create `packages/gateway/package.json`:
```json
{
  "name": "@upstash/box-gateway",
  "version": "0.0.0",
  "type": "module",
  "main": "src/index.ts",
  "scripts": {
    "test": "vitest run",
    "test:watch": "vitest",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@upstash/box": "^0.1.0",
    "@upstash/redis": "^1.34.0",
    "@anthropic-ai/sdk": "^0.40.0",
    "zod": "^3.23.0"
  },
  "devDependencies": {
    "typescript": "^5.5.0",
    "vitest": "^2.0.0"
  }
}
```

- [ ] **Step 3: Write the TS + vitest config**

Create `packages/gateway/tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ES2022",
    "moduleResolution": "bundler",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "noEmit": true,
    "types": ["node"]
  },
  "include": ["src", "test"]
}
```

Create `packages/gateway/vitest.config.ts`:
```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["test/**/*.test.ts"], environment: "node" },
});
```

- [ ] **Step 4: Write a smoke test**

Create `packages/gateway/test/smoke.test.ts`:
```ts
import { expect, test } from "vitest";

test("smoke: test runner works", () => {
  expect(1 + 1).toBe(2);
});
```

- [ ] **Step 5: Install and run**

Run: `npm install && npm test -w @upstash/box-gateway`
Expected: vitest runs, `smoke` passes (1 passed).

- [ ] **Step 6: Commit**

```bash
git add package.json packages/gateway
git commit -m "chore: scaffold box-gateway workspace + gateway package"
```

---

### Task 2: Core types + objective ladder scoring

**Files:**
- Create: `packages/gateway/src/types.ts`, `packages/gateway/src/objective.ts`
- Test: `packages/gateway/test/objective.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces (relied on by every later task):
  - Types: `Harness`, `AgentConfig`, `Rung`, `ObjectiveSignals`, `RunOutcome`, `EvalResult`, `CandidateResult`, `TaskRecord`, `RoutingConfig`.
  - `deriveRung(signals: Pick<ObjectiveSignals,"patchApplies"|"built"|"regressionOk"|"targetPass">): Rung`
  - `objectiveScore(signals: ObjectiveSignals): number` (0..1)
  - `objectiveRegressed(current: ObjectiveSignals, candidate: ObjectiveSignals): boolean`

- [ ] **Step 1: Write the failing test**

Create `packages/gateway/test/objective.test.ts`:
```ts
import { describe, expect, test } from "vitest";
import { deriveRung, objectiveScore, objectiveRegressed } from "../src/objective";
import type { ObjectiveSignals } from "../src/types";

const sig = (o: Partial<ObjectiveSignals>): ObjectiveSignals => ({
  rung: "none", patchApplies: false, built: false, regressionOk: false, ...o,
});

describe("deriveRung", () => {
  test("stops at the first failed rung", () => {
    expect(deriveRung({ patchApplies: false, built: false, regressionOk: false })).toBe("none");
    expect(deriveRung({ patchApplies: true, built: false, regressionOk: false })).toBe("applies");
    expect(deriveRung({ patchApplies: true, built: true, regressionOk: false })).toBe("builds");
    expect(deriveRung({ patchApplies: true, built: true, regressionOk: true })).toBe("no-regression");
    expect(deriveRung({ patchApplies: true, built: true, regressionOk: true, targetPass: true })).toBe("target-pass");
  });
  test("targetPass=false does not promote past no-regression", () => {
    expect(deriveRung({ patchApplies: true, built: true, regressionOk: true, targetPass: false })).toBe("no-regression");
  });
});

describe("objectiveScore", () => {
  test("maps each rung to an increasing score", () => {
    expect(objectiveScore(sig({ rung: "none" }))).toBe(0);
    expect(objectiveScore(sig({ rung: "applies" }))).toBe(0.25);
    expect(objectiveScore(sig({ rung: "builds" }))).toBe(0.5);
    expect(objectiveScore(sig({ rung: "no-regression" }))).toBe(0.75);
    expect(objectiveScore(sig({ rung: "target-pass" }))).toBe(1);
  });
});

describe("objectiveRegressed", () => {
  test("flags a candidate that broke a rung the current agent passed", () => {
    const current = sig({ rung: "no-regression", patchApplies: true, built: true, regressionOk: true });
    const candidateBrokeTests = sig({ rung: "builds", patchApplies: true, built: true, regressionOk: false });
    expect(objectiveRegressed(current, candidateBrokeTests)).toBe(true);
  });
  test("does not flag when candidate matches or exceeds the current agent", () => {
    const current = sig({ rung: "builds", patchApplies: true, built: true });
    const candidate = sig({ rung: "no-regression", patchApplies: true, built: true, regressionOk: true });
    expect(objectiveRegressed(current, candidate)).toBe(false);
  });
  test("flags a target-pass regression", () => {
    const current = sig({ rung: "target-pass", patchApplies: true, built: true, regressionOk: true, targetPass: true });
    const candidate = sig({ rung: "no-regression", patchApplies: true, built: true, regressionOk: true, targetPass: false });
    expect(objectiveRegressed(current, candidate)).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -w @upstash/box-gateway -- objective`
Expected: FAIL — cannot find module `../src/objective`.

- [ ] **Step 3: Write the types**

Create `packages/gateway/src/types.ts`:
```ts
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
```

- [ ] **Step 4: Write the objective scoring**

Create `packages/gateway/src/objective.ts`:
```ts
import type { ObjectiveSignals, Rung } from "./types";

const RUNG_SCORE: Record<Rung, number> = {
  "none": 0,
  "applies": 0.25,
  "builds": 0.5,
  "no-regression": 0.75,
  "target-pass": 1,
};

const RUNG_ORDER: Rung[] = ["none", "applies", "builds", "no-regression", "target-pass"];

export function deriveRung(
  s: Pick<ObjectiveSignals, "patchApplies" | "built" | "regressionOk" | "targetPass">,
): Rung {
  if (!s.patchApplies) return "none";
  if (!s.built) return "applies";
  if (!s.regressionOk) return "builds";
  if (s.targetPass === true) return "target-pass";
  return "no-regression";
}

export function objectiveScore(signals: ObjectiveSignals): number {
  return RUNG_SCORE[signals.rung];
}

export function objectiveRegressed(
  current: ObjectiveSignals,
  candidate: ObjectiveSignals,
): boolean {
  if (current.built && !candidate.built) return true;
  if (current.regressionOk && !candidate.regressionOk) return true;
  if (current.targetPass === true && candidate.targetPass === false) return true;
  // General ladder drop below the current agent also counts as a regression.
  return RUNG_ORDER.indexOf(candidate.rung) < RUNG_ORDER.indexOf(current.rung);
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npm test -w @upstash/box-gateway -- objective`
Expected: PASS (all objective tests green).

- [ ] **Step 6: Commit**

```bash
git add packages/gateway/src/types.ts packages/gateway/src/objective.ts packages/gateway/test/objective.test.ts
git commit -m "feat: core types + objective ladder scoring"
```

---

### Task 3: Safe-to-switch verdict

**Files:**
- Create: `packages/gateway/src/verdict.ts`
- Test: `packages/gateway/test/verdict.test.ts`

**Interfaces:**
- Consumes: `TaskRecord`, `AgentConfig` (Task 2).
- Produces:
  - `interface VerdictThresholds { minTasks: number; winRate: number; maxCostDeltaUsd: number; maxSpeedDeltaMs: number }`
  - `const DEFAULT_THRESHOLDS: VerdictThresholds`
  - `interface Verdict { candidate: AgentConfig; tasks: number; winRate: number; meanCostDeltaUsd: number; meanSpeedDeltaMs: number; regressions: number; safe: boolean; blockers: string[] }`
  - `sameConfig(a: AgentConfig, b: AgentConfig): boolean`
  - `computeVerdict(records: TaskRecord[], candidate: AgentConfig, thresholds?: VerdictThresholds): Verdict`

- [ ] **Step 1: Write the failing test**

Create `packages/gateway/test/verdict.test.ts`:
```ts
import { describe, expect, test } from "vitest";
import { computeVerdict, DEFAULT_THRESHOLDS, sameConfig } from "../src/verdict";
import type { AgentConfig, CandidateResult, RunOutcome, TaskRecord } from "../src/types";

const CURRENT: AgentConfig = { harness: "claude-code", model: "anthropic/claude-sonnet-4-5" };
const CAND: AgentConfig = { harness: "codex", model: "openai/gpt-5-codex" };

const outcome = (config: AgentConfig, costUsd: number, latencyMs: number): RunOutcome => ({
  config, result: "", costUsd, latencyMs,
  objective: { rung: "no-regression", patchApplies: true, built: true, regressionOk: true },
});

const record = (
  winner: "current" | "candidate" | "tie",
  opts: { regression?: boolean; candCost?: number; candMs?: number } = {},
): TaskRecord => {
  const cand: CandidateResult = {
    outcome: outcome(CAND, opts.candCost ?? 0.5, opts.candMs ?? 1000),
    eval: {
      objectiveScore: 0.75, judgeScore: winner === "candidate" ? 1 : 0,
      combined: winner === "candidate" ? 0.8 : 0.2, winner,
      rationale: "", objectiveRegression: opts.regression ?? false,
    },
  };
  return { id: "t", prompt: "p", ts: 0, current: outcome(CURRENT, 1, 2000), candidates: [cand] };
};

describe("computeVerdict", () => {
  test("safe when win-rate high, no regressions, cost/speed better", () => {
    const records = [record("candidate"), record("candidate"), record("candidate")];
    const v = computeVerdict(records, CAND);
    expect(v.winRate).toBeCloseTo(1);
    expect(v.safe).toBe(true);
    expect(v.blockers).toHaveLength(0);
  });

  test("blocked by too few tasks", () => {
    const v = computeVerdict([record("candidate")], CAND);
    expect(v.safe).toBe(false);
    expect(v.blockers.some((b) => b.includes("tasks"))).toBe(true);
  });

  test("any objective regression blocks the switch", () => {
    const records = [record("candidate"), record("candidate"), record("candidate", { regression: true })];
    const v = computeVerdict(records, CAND);
    expect(v.regressions).toBe(1);
    expect(v.safe).toBe(false);
    expect(v.blockers.some((b) => b.includes("regression"))).toBe(true);
  });

  test("low win-rate blocks the switch", () => {
    const records = [record("candidate"), record("current"), record("current")];
    const v = computeVerdict(records, CAND);
    expect(v.winRate).toBeCloseTo(1 / 3);
    expect(v.safe).toBe(false);
    expect(v.blockers.some((b) => b.includes("win-rate"))).toBe(true);
  });

  test("only counts records that contain this candidate", () => {
    const other: AgentConfig = { harness: "opencode", model: "x" };
    const v = computeVerdict([record("candidate")], other);
    expect(v.tasks).toBe(0);
    expect(v.safe).toBe(false);
  });
});

test("sameConfig compares harness + model", () => {
  expect(sameConfig(CAND, { ...CAND })).toBe(true);
  expect(sameConfig(CAND, CURRENT)).toBe(false);
});

test("DEFAULT_THRESHOLDS are sane for a demo", () => {
  expect(DEFAULT_THRESHOLDS.minTasks).toBeGreaterThan(0);
  expect(DEFAULT_THRESHOLDS.winRate).toBeGreaterThan(0.5);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -w @upstash/box-gateway -- verdict`
Expected: FAIL — cannot find module `../src/verdict`.

- [ ] **Step 3: Write the implementation**

Create `packages/gateway/src/verdict.ts`:
```ts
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -w @upstash/box-gateway -- verdict`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/gateway/src/verdict.ts packages/gateway/test/verdict.test.ts
git commit -m "feat: per-candidate safe-to-switch verdict"
```

---

### Task 4: Pairwise LLM judge (bias-guarded)

**Files:**
- Create: `packages/gateway/src/judge.ts`
- Test: `packages/gateway/test/judge.test.ts`

**Interfaces:**
- Consumes: `RunOutcome` (Task 2).
- Produces:
  - `interface JudgeInput { prompt: string; current: RunOutcome; candidate: RunOutcome }`
  - `interface JudgeVerdict { prefersCandidate: boolean; rationale: string }`
  - `type Judge = (input: JudgeInput) => Promise<JudgeVerdict>`
  - `createAnthropicJudge(client: Anthropic, opts?: { model?: string; sideForIndex?: (i: number) => "candidate-first" | "current-first" }): Judge`
  - The judge randomizes presentation order (position-bias guard), instructs the model to ignore length (verbosity-bias guard), and maps the model's chosen side back to the real candidate. `sideForIndex` is injectable so tests are deterministic.

- [ ] **Step 1: Write the failing test**

Create `packages/gateway/test/judge.test.ts`:
```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -w @upstash/box-gateway -- judge`
Expected: FAIL — cannot find module `../src/judge`.

- [ ] **Step 3: Write the implementation**

Create `packages/gateway/src/judge.ts`:
```ts
import type Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { RunOutcome } from "./types";

export interface JudgeInput {
  prompt: string;
  current: RunOutcome;
  candidate: RunOutcome;
}

export interface JudgeVerdict {
  prefersCandidate: boolean;
  rationale: string;
}

export type Judge = (input: JudgeInput) => Promise<JudgeVerdict>;

const JUDGE_MODEL = "claude-opus-4-8";

const VerdictSchema = z.object({
  winner: z.enum(["A", "B"]),
  rationale: z.string(),
});

const SYSTEM = [
  "You are a strict, impartial judge comparing two AI coding-agent results for the same task.",
  "Decide which result better accomplishes the task. Judge on correctness and quality only.",
  "Ignore response length and verbosity — a longer answer is not automatically better.",
  "Answer A or B, then give a one-sentence rationale.",
].join(" ");

/**
 * Pairwise judge. Presentation order is randomized per call (position-bias
 * guard) and mapped back to the real candidate. Uses a model distinct from the
 * agents under test (self-preference guard) and adaptive thinking.
 */
export function createAnthropicJudge(
  client: Anthropic,
  opts: { model?: string; sideForIndex?: (i: number) => "candidate-first" | "current-first" } = {},
): Judge {
  const model = opts.model ?? JUDGE_MODEL;
  let counter = 0;
  const pickSide = opts.sideForIndex ?? (() => (Math.random() < 0.5 ? "candidate-first" : "current-first"));

  return async (input) => {
    const side = pickSide(counter++);
    const candidateFirst = side === "candidate-first";
    const A = candidateFirst ? input.candidate : input.current;
    const B = candidateFirst ? input.current : input.candidate;

    const userText = [
      `TASK:\n${input.prompt}`,
      `\n--- RESULT A ---\n${A.result}`,
      `\n--- RESULT B ---\n${B.result}`,
      `\nWhich result better accomplishes the task, A or B?`,
    ].join("\n");

    const response = await client.messages.parse({
      model,
      max_tokens: 1024,
      thinking: { type: "adaptive" },
      system: SYSTEM,
      messages: [{ role: "user", content: userText }],
      output_config: { format: zodOutputFormat(VerdictSchema) },
    });

    const parsed = response.parsed_output as z.infer<typeof VerdictSchema> | null;
    if (!parsed) return { prefersCandidate: false, rationale: "judge returned no verdict" };

    const winnerIsA = parsed.winner === "A";
    const prefersCandidate = candidateFirst ? winnerIsA : !winnerIsA;
    return { prefersCandidate, rationale: parsed.rationale };
  };
}
```

> Note: `zodOutputFormat(VerdictSchema)` runs when building the `parse` args, but the fake client in the test ignores those args, so no network call happens. `claude-opus-4-8` and the "length" bias-guard text are in the args object the test inspects.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -w @upstash/box-gateway -- judge`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/gateway/src/judge.ts packages/gateway/test/judge.test.ts
git commit -m "feat: bias-guarded pairwise LLM judge"
```

---

### Task 5: Evaluator (fuse objective + judge, objective dominates)

**Files:**
- Create: `packages/gateway/src/evaluator.ts`
- Test: `packages/gateway/test/evaluator.test.ts`

**Interfaces:**
- Consumes: `RunOutcome`, `EvalResult` (Task 2); `objectiveScore`, `objectiveRegressed` (Task 2); `Judge`, `JudgeInput` (Task 4).
- Produces:
  - `interface EvaluateArgs { prompt: string; current: RunOutcome; candidate: RunOutcome; judge: Judge }`
  - `const WEIGHTS = { objective: 0.7, judge: 0.3 }`
  - `evaluate(args: EvaluateArgs): Promise<EvalResult>`
  - Rules: `judgeScore = prefersCandidate ? 1 : 0`; `objectiveScore` = candidate ladder score; `combined = 0.7*objectiveScore + 0.3*judgeScore`. **Guardrail:** if `objectiveRegressed(current, candidate)`, `winner = "current"` and `objectiveRegression = true` regardless of judge. Otherwise `winner = combined > 0.55 ? "candidate" : combined < 0.45 ? "current" : "tie"`.

- [ ] **Step 1: Write the failing test**

Create `packages/gateway/test/evaluator.test.ts`:
```ts
import { describe, expect, test } from "vitest";
import { evaluate } from "../src/evaluator";
import type { Judge } from "../src/judge";
import type { ObjectiveSignals, RunOutcome } from "../src/types";

const sig = (o: Partial<ObjectiveSignals>): ObjectiveSignals => ({
  rung: "none", patchApplies: false, built: false, regressionOk: false, ...o,
});
const outcome = (obj: ObjectiveSignals): RunOutcome => ({
  config: { harness: "codex", model: "m" }, result: "r", costUsd: 0, latencyMs: 0, objective: obj,
});
const judgeYes: Judge = async () => ({ prefersCandidate: true, rationale: "cand" });
const judgeNo: Judge = async () => ({ prefersCandidate: false, rationale: "cur" });

describe("evaluate", () => {
  test("candidate wins when it clears the ladder and the judge prefers it", async () => {
    const current = outcome(sig({ rung: "builds", patchApplies: true, built: true }));
    const candidate = outcome(sig({ rung: "target-pass", patchApplies: true, built: true, regressionOk: true, targetPass: true }));
    const r = await evaluate({ prompt: "p", current, candidate, judge: judgeYes });
    expect(r.objectiveScore).toBe(1);
    expect(r.judgeScore).toBe(1);
    expect(r.combined).toBeCloseTo(1);
    expect(r.winner).toBe("candidate");
    expect(r.objectiveRegression).toBe(false);
    expect(r.rationale).toBe("cand");
  });

  test("objective regression forces current to win even if the judge prefers candidate", async () => {
    const current = outcome(sig({ rung: "no-regression", patchApplies: true, built: true, regressionOk: true }));
    const candidate = outcome(sig({ rung: "builds", patchApplies: true, built: true, regressionOk: false }));
    const r = await evaluate({ prompt: "p", current, candidate, judge: judgeYes });
    expect(r.objectiveRegression).toBe(true);
    expect(r.winner).toBe("current");
  });

  test("tie band when objective is middling and judge is negative", async () => {
    const current = outcome(sig({ rung: "builds", patchApplies: true, built: true }));
    const candidate = outcome(sig({ rung: "builds", patchApplies: true, built: true })); // score 0.5
    const r = await evaluate({ prompt: "p", current, candidate, judge: judgeNo });
    // combined = 0.7*0.5 + 0.3*0 = 0.35 -> current
    expect(r.combined).toBeCloseTo(0.35);
    expect(r.winner).toBe("current");
  });

  test("judge lifts a solid candidate into the win band", async () => {
    const current = outcome(sig({ rung: "no-regression", patchApplies: true, built: true, regressionOk: true }));
    const candidate = outcome(sig({ rung: "no-regression", patchApplies: true, built: true, regressionOk: true })); // 0.75
    const r = await evaluate({ prompt: "p", current, candidate, judge: judgeYes });
    // combined = 0.7*0.75 + 0.3*1 = 0.825 -> candidate
    expect(r.combined).toBeCloseTo(0.825);
    expect(r.winner).toBe("candidate");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -w @upstash/box-gateway -- evaluator`
Expected: FAIL — cannot find module `../src/evaluator`.

- [ ] **Step 3: Write the implementation**

Create `packages/gateway/src/evaluator.ts`:
```ts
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -w @upstash/box-gateway -- evaluator`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/gateway/src/evaluator.ts packages/gateway/test/evaluator.test.ts
git commit -m "feat: hybrid evaluator with objective-dominates guardrail"
```

---

### Task 6: Store (Upstash Redis wrapper)

**Files:**
- Create: `packages/gateway/src/store.ts`
- Test: `packages/gateway/test/store.test.ts`

**Interfaces:**
- Consumes: `TaskRecord`, `RoutingConfig` (Task 2).
- Produces:
  - `interface RedisLike { set(k: string, v: unknown): Promise<unknown>; get<T>(k: string): Promise<T | null>; lpush(k: string, ...v: unknown[]): Promise<number>; lrange<T>(k: string, start: number, stop: number): Promise<T[]> }`
  - `class Store` with constructor `(redis: RedisLike, opts?: { prefix?: string })` and methods:
    - `saveRecord(r: TaskRecord): Promise<void>`
    - `listRecords(limit?: number): Promise<TaskRecord[]>` (newest first)
    - `getRouting(): Promise<RoutingConfig | null>`
    - `setRouting(c: RoutingConfig): Promise<void>`
  - Keys: `${prefix}:records` (list), `${prefix}:routing` (string). Default prefix `"box-gateway"`.
  - Relies on `@upstash/redis` auto-serialization — objects are pushed/set directly, never `JSON.stringify`d.

- [ ] **Step 1: Write the failing test**

Create `packages/gateway/test/store.test.ts`:
```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -w @upstash/box-gateway -- store`
Expected: FAIL — cannot find module `../src/store`.

- [ ] **Step 3: Write the implementation**

Create `packages/gateway/src/store.ts`:
```ts
import type { RoutingConfig, TaskRecord } from "./types";

export interface RedisLike {
  set(k: string, v: unknown): Promise<unknown>;
  get<T>(k: string): Promise<T | null>;
  lpush(k: string, ...v: unknown[]): Promise<number>;
  lrange<T>(k: string, start: number, stop: number): Promise<T[]>;
}

export class Store {
  private readonly recordsKey: string;
  private readonly routingKey: string;

  constructor(private readonly redis: RedisLike, opts: { prefix?: string } = {}) {
    const prefix = opts.prefix ?? "box-gateway";
    this.recordsKey = `${prefix}:records`;
    this.routingKey = `${prefix}:routing`;
  }

  async saveRecord(record: TaskRecord): Promise<void> {
    // @upstash/redis serializes the object for us — do not stringify.
    await this.redis.lpush(this.recordsKey, record);
  }

  async listRecords(limit = 100): Promise<TaskRecord[]> {
    return this.redis.lrange<TaskRecord>(this.recordsKey, 0, limit - 1);
  }

  async getRouting(): Promise<RoutingConfig | null> {
    return this.redis.get<RoutingConfig>(this.routingKey);
  }

  async setRouting(config: RoutingConfig): Promise<void> {
    await this.redis.set(this.routingKey, config);
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -w @upstash/box-gateway -- store`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/gateway/src/store.ts packages/gateway/test/store.test.ts
git commit -m "feat: Upstash Redis store for records + routing config"
```

---

### Task 7: Objective-check runner (Box shell ladder + test restore)

**Files:**
- Create: `packages/gateway/src/objective-runner.ts`
- Test: extend `packages/gateway/test/objective.test.ts` (pure mapping only)

**Interfaces:**
- Consumes: `ObjectiveSignals` (Task 2), `deriveRung` (Task 2).
- Produces:
  - `interface BoxLike { exec: { command(cmd: string): Promise<{ exitCode: number | null; result: string }> }; git: { diff(): Promise<string>; exec(o: { args: string[] }): Promise<{ output: string }> } }`
  - `interface ObjectiveOpts { buildCmd?: string; testCmd?: string; testPathspec?: string }`
  - `signalsFromChecks(checks: { patchApplies: boolean; built: boolean; regressionOk: boolean; targetPass?: boolean; diffLines?: number }): ObjectiveSignals` — pure, sets `rung` via `deriveRung`.
  - `runObjectiveChecks(box: BoxLike, opts?: ObjectiveOpts): Promise<ObjectiveSignals>` — runs the ladder: diff → build → **restore test files via git checkout** → test. Restores tests before grading so a candidate can't pass by editing them.

- [ ] **Step 1: Write the failing test (pure mapping)**

Append to `packages/gateway/test/objective.test.ts`:
```ts
import { signalsFromChecks } from "../src/objective-runner";

describe("signalsFromChecks", () => {
  test("derives the rung and preserves the raw booleans", () => {
    const s = signalsFromChecks({ patchApplies: true, built: true, regressionOk: false, diffLines: 12 });
    expect(s.rung).toBe("builds");
    expect(s.built).toBe(true);
    expect(s.regressionOk).toBe(false);
    expect(s.diffLines).toBe(12);
  });
  test("promotes to target-pass when the target test passes", () => {
    const s = signalsFromChecks({ patchApplies: true, built: true, regressionOk: true, targetPass: true });
    expect(s.rung).toBe("target-pass");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -w @upstash/box-gateway -- objective`
Expected: FAIL — cannot find module `../src/objective-runner`.

- [ ] **Step 3: Write the implementation**

Create `packages/gateway/src/objective-runner.ts`:
```ts
import type { ObjectiveSignals } from "./types";
import { deriveRung } from "./objective";

export interface BoxLike {
  exec: { command(cmd: string): Promise<{ exitCode: number | null; result: string }> };
  git: {
    diff(): Promise<string>;
    exec(o: { args: string[] }): Promise<{ output: string }>;
  };
}

export interface ObjectiveOpts {
  buildCmd?: string;     // default "npm run build"
  testCmd?: string;      // default "npm test"
  testPathspec?: string; // git pathspec for test files to restore, e.g. "'**/*.test.ts'"
}

interface Checks {
  patchApplies: boolean;
  built: boolean;
  regressionOk: boolean;
  targetPass?: boolean;
  diffLines?: number;
}

/** Pure: turn raw ladder booleans into ObjectiveSignals with a derived rung. */
export function signalsFromChecks(checks: Checks): ObjectiveSignals {
  return {
    rung: deriveRung(checks),
    patchApplies: checks.patchApplies,
    built: checks.built,
    regressionOk: checks.regressionOk,
    targetPass: checks.targetPass,
    diffLines: checks.diffLines,
  };
}

/**
 * Runs the cheapest-first objective ladder inside a Box after an agent finished.
 * Restores test files from git before grading (anti-tamper) so a candidate that
 * edited tests can't inflate its score.
 */
export async function runObjectiveChecks(box: BoxLike, opts: ObjectiveOpts = {}): Promise<ObjectiveSignals> {
  const buildCmd = opts.buildCmd ?? "npm run build";
  const testCmd = opts.testCmd ?? "npm test";
  const testPathspec = opts.testPathspec;

  // 1. patch applies — did the agent produce a coherent diff?
  const diff = await box.git.diff();
  const diffLines = diff ? diff.split("\n").length : 0;
  const patchApplies = diff.trim().length > 0 && !diff.includes("<<<<<<<");
  if (!patchApplies) return signalsFromChecks({ patchApplies: false, built: false, regressionOk: false, diffLines });

  // 2. builds
  const build = await box.exec.command(buildCmd);
  const built = build.exitCode === 0;
  if (!built) return signalsFromChecks({ patchApplies: true, built: false, regressionOk: false, diffLines });

  // Anti-tamper: restore test files to their committed state before grading.
  if (testPathspec) {
    await box.git.exec({ args: ["checkout", "--", testPathspec] });
  }

  // 3. no regression — pre-existing suite still green
  const test = await box.exec.command(testCmd);
  const regressionOk = test.exitCode === 0;

  // targetPass is left undefined in the POC (single suite covers both roles).
  return signalsFromChecks({ patchApplies: true, built: true, regressionOk, diffLines });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -w @upstash/box-gateway -- objective`
Expected: PASS (both `deriveRung`/`objectiveScore` and the new `signalsFromChecks` tests).

- [ ] **Step 5: Commit**

```bash
git add packages/gateway/src/objective-runner.ts packages/gateway/test/objective.test.ts
git commit -m "feat: Box objective-check ladder with pre-grade test restore"
```

---

### Task 8: Shadow runner (fork snapshot, run candidate)

**Files:**
- Create: `packages/gateway/src/shadow-runner.ts`
- Test: covered via `gateway.test.ts` (Task 9) with an injected fake; no separate unit test (thin I/O).

**Interfaces:**
- Consumes: `AgentConfig`, `RunOutcome` (Task 2); `BoxLike`, `runObjectiveChecks`, `ObjectiveOpts` (Task 7).
- Produces:
  - `interface ShadowBox extends BoxLike { agent: { run(o: { prompt: string; timeout?: number }): Promise<{ status: string; result: string; cost: { totalUsd: number } }> } }`
  - `type ShadowBoxFactory = (candidate: AgentConfig) => Promise<ShadowBox>` — builds a Box for the candidate from the start snapshot (default impl uses `Box.fromSnapshot` + candidate agent config; injectable for tests and for the fromSnapshot-vs-fresh decision).
  - `interface ShadowArgs { prompt: string; candidate: AgentConfig; boxFactory: ShadowBoxFactory; objectiveOpts?: ObjectiveOpts; now?: () => number }`
  - `runShadow(args: ShadowArgs): Promise<RunOutcome>`

- [ ] **Step 1: Write the implementation**

Create `packages/gateway/src/shadow-runner.ts`:
```ts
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
```

> **Risk (documented in spec §11):** Box snapshots restore agent harness/model settings, so `Box.fromSnapshot` may reuse the incumbent harness. The default factory (wired in Task 9) creates the shadow box via `Box.fromSnapshot` and passes the candidate's `{ harness, model }`; if the SDK rejects overriding the harness on a restored box, swap the factory to create a fresh Box with the candidate agent and re-clone the repo at the recorded commit. `runShadow` is agnostic to this — it only needs a `ShadowBox`.

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck -w @upstash/box-gateway`
Expected: no type errors.

- [ ] **Step 3: Commit**

```bash
git add packages/gateway/src/shadow-runner.ts
git commit -m "feat: shadow runner (fork snapshot, run candidate, score)"
```

---

### Task 9: Gateway orchestrator + public exports

**Files:**
- Create: `packages/gateway/src/gateway.ts`, `packages/gateway/src/index.ts`
- Test: `packages/gateway/test/gateway.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces:
  - `interface CurrentBox extends ShadowBox {}` (the prod box already has an agent)
  - `interface GatewayDeps { currentBox: CurrentBox; store: Store; judge: Judge; boxFactory: ShadowBoxFactory; objectiveOpts?: ObjectiveOpts; now?: () => number; genId?: () => string; onError?: (e: unknown) => void }`
  - `class Gateway` with:
    - `constructor(deps: GatewayDeps)`
    - `run(input: { prompt: string }): Promise<{ result: string }>` — runs the **current** agent, scores it, returns its result immediately, and fires the shadow evaluation for every configured candidate in the background (`void this.shadow(...)`).
    - `shadow(prompt: string, currentOutcome: RunOutcome): Promise<TaskRecord>` — reads routing config, runs each candidate via `runShadow` concurrently (`Promise.all`), evaluates each against the current outcome, persists one `TaskRecord`. Exposed for deterministic testing (the test awaits it directly rather than the fire-and-forget path).
  - `index.ts` re-exports all public types and classes.

- [ ] **Step 1: Write the failing test**

Create `packages/gateway/test/gateway.test.ts`:
```ts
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
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -w @upstash/box-gateway -- gateway`
Expected: FAIL — cannot find module `../src/gateway`.

- [ ] **Step 3: Write the gateway**

Create `packages/gateway/src/gateway.ts`:
```ts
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

    const results = await Promise.all(
      candidates.map(async (candidate): Promise<CandidateResult> => {
        const outcome = await runShadow({
          prompt, candidate, boxFactory: this.deps.boxFactory,
          objectiveOpts: this.deps.objectiveOpts, now: this.now,
        });
        const evalResult = await evaluate({ prompt, current, candidate: outcome, judge: this.deps.judge });
        return { outcome, eval: evalResult };
      }),
    );

    const record: TaskRecord = { id: this.genId(), prompt, ts: this.now(), current, candidates: results };
    await this.deps.store.saveRecord(record);
    return record;
  }
}
```

- [ ] **Step 4: Write the public exports**

Create `packages/gateway/src/index.ts`:
```ts
export * from "./types";
export { deriveRung, objectiveScore, objectiveRegressed } from "./objective";
export { computeVerdict, DEFAULT_THRESHOLDS, sameConfig } from "./verdict";
export type { Verdict, VerdictThresholds } from "./verdict";
export { createAnthropicJudge } from "./judge";
export type { Judge, JudgeInput, JudgeVerdict } from "./judge";
export { evaluate, WEIGHTS } from "./evaluator";
export { Store } from "./store";
export type { RedisLike } from "./store";
export { runObjectiveChecks, signalsFromChecks } from "./objective-runner";
export type { BoxLike, ObjectiveOpts } from "./objective-runner";
export { runShadow } from "./shadow-runner";
export type { ShadowBox, ShadowBoxFactory } from "./shadow-runner";
export { Gateway } from "./gateway";
export type { GatewayDeps, CurrentBox } from "./gateway";
```

- [ ] **Step 5: Run tests + typecheck**

Run: `npm test -w @upstash/box-gateway && npm run typecheck -w @upstash/box-gateway`
Expected: all tests pass; no type errors.

- [ ] **Step 6: Commit**

```bash
git add packages/gateway/src/gateway.ts packages/gateway/src/index.ts packages/gateway/test/gateway.test.ts
git commit -m "feat: Gateway orchestrator (current run + parallel candidate shadowing) and public API"
```

---

### Task 10: Real-Box integration test (flag-gated) + demo factory

**Files:**
- Create: `packages/gateway/src/box-factory.ts`, `packages/gateway/test/integration.box.test.ts`

**Interfaces:**
- Consumes: `@upstash/box`, `AgentConfig`, `ShadowBox`, `ShadowBoxFactory` (Tasks 2, 8).
- Produces:
  - `harnessEnum(h: Harness): Agent` — maps our string union to Box's `Agent.ClaudeCode | Agent.Codex | Agent.OpenCode`.
  - `apiKeyForHarness(h: Harness): string` — reads `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `OPENCODE_API_KEY`.
  - `createFromSnapshotFactory(snapshotId: string): ShadowBoxFactory` — default demo factory that forks the start snapshot per candidate.

- [ ] **Step 1: Write the demo box factory**

Create `packages/gateway/src/box-factory.ts`:
```ts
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
```

- [ ] **Step 2: Write the flag-gated integration test**

Create `packages/gateway/test/integration.box.test.ts`:
```ts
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
      objectiveOpts: { testPathspec: "'**/*.test.*'" },
    });

    expect(outcome.config).toEqual(candidate);
    expect(["applies", "builds", "no-regression", "target-pass"]).toContain(outcome.objective.rung);
    await current.delete();
  }, 600_000);
});
```

- [ ] **Step 3: Verify the suite still passes without the flag**

Run: `npm test -w @upstash/box-gateway`
Expected: PASS; the integration test is skipped (`RUN_BOX_IT` unset → `describe.runIf(false)`).

- [ ] **Step 4: Commit**

```bash
git add packages/gateway/src/box-factory.ts packages/gateway/test/integration.box.test.ts
git commit -m "feat: demo Box factory + flag-gated real-Box integration test"
```

---

### Task 11: Dashboard API routes (records, aggregate, routing/switch)

**Files:**
- Create: `apps/dashboard/package.json`, `apps/dashboard/next.config.mjs`, `apps/dashboard/tsconfig.json`, `apps/dashboard/lib/store.ts`, `apps/dashboard/app/api/records/route.ts`, `apps/dashboard/app/api/routing/route.ts`

**Interfaces:**
- Consumes: `@upstash/box-gateway` (`Store`, `computeVerdict`, `sameConfig`, types).
- Produces:
  - `GET /api/records` → `{ records: TaskRecord[] }`
  - `GET /api/routing` → `{ routing: RoutingConfig | null; verdicts: Verdict[] }` (one verdict per candidate)
  - `POST /api/routing` with body `{ action: "set-candidates", candidates: AgentConfig[] } | { action: "switch", candidate: AgentConfig }` → updated `{ routing }`. `switch` sets `active` to the chosen candidate and removes it from `candidates`.

- [ ] **Step 1: Write the dashboard package + config**

Create `apps/dashboard/package.json`:
```json
{
  "name": "box-gateway-dashboard",
  "private": true,
  "type": "module",
  "scripts": { "dev": "next dev", "build": "next build", "start": "next start" },
  "dependencies": {
    "@upstash/box-gateway": "*",
    "@upstash/redis": "^1.34.0",
    "next": "^15.0.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  },
  "devDependencies": { "typescript": "^5.5.0", "@types/react": "^19.0.0", "@types/node": "^20.0.0" }
}
```

Create `apps/dashboard/next.config.mjs`:
```js
export default { transpilePackages: ["@upstash/box-gateway"] };
```

Create `apps/dashboard/tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022", "lib": ["dom", "dom.iterable", "ES2022"],
    "module": "ESNext", "moduleResolution": "bundler", "jsx": "preserve",
    "strict": true, "esModuleInterop": true, "skipLibCheck": true, "noEmit": true,
    "plugins": [{ "name": "next" }]
  },
  "include": ["**/*.ts", "**/*.tsx", ".next/types/**/*.ts"]
}
```

- [ ] **Step 2: Write the shared store helper**

Create `apps/dashboard/lib/store.ts`:
```ts
import { Redis } from "@upstash/redis";
import { Store } from "@upstash/box-gateway";

export function getStore(): Store {
  return new Store(Redis.fromEnv() as unknown as ConstructorParameters<typeof Store>[0]);
}
```

- [ ] **Step 3: Write the records route**

Create `apps/dashboard/app/api/records/route.ts`:
```ts
import { NextResponse } from "next/server";
import { getStore } from "../../../lib/store";

export const dynamic = "force-dynamic";

export async function GET() {
  const records = await getStore().listRecords(100);
  return NextResponse.json({ records });
}
```

- [ ] **Step 4: Write the routing route**

Create `apps/dashboard/app/api/routing/route.ts`:
```ts
import { NextResponse } from "next/server";
import { computeVerdict, sameConfig, type AgentConfig, type RoutingConfig } from "@upstash/box-gateway";
import { getStore } from "../../../lib/store";

export const dynamic = "force-dynamic";

export async function GET() {
  const store = getStore();
  const routing = await store.getRouting();
  const records = await store.listRecords(100);
  const verdicts = (routing?.candidates ?? []).map((c) => computeVerdict(records, c));
  return NextResponse.json({ routing, verdicts });
}

export async function POST(req: Request) {
  const store = getStore();
  const body = (await req.json()) as
    | { action: "set-candidates"; candidates: AgentConfig[] }
    | { action: "switch"; candidate: AgentConfig };

  const current = (await store.getRouting()) ?? { active: { harness: "claude-code", model: "unknown" }, candidates: [] } as RoutingConfig;

  let next: RoutingConfig;
  if (body.action === "set-candidates") {
    next = { ...current, candidates: body.candidates };
  } else {
    // Promote the chosen candidate to active; drop it from the candidate list.
    next = {
      active: body.candidate,
      candidates: current.candidates.filter((c) => !sameConfig(c, body.candidate)),
    };
  }

  await store.setRouting(next);
  return NextResponse.json({ routing: next });
}
```

- [ ] **Step 5: Verify it builds**

Run: `npm install && npm run build -w box-gateway-dashboard`
Expected: Next build succeeds (routes compile). If env vars are required at build time, set placeholder `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`.

- [ ] **Step 6: Commit**

```bash
git add apps/dashboard/package.json apps/dashboard/next.config.mjs apps/dashboard/tsconfig.json apps/dashboard/lib apps/dashboard/app/api
git commit -m "feat: dashboard API routes (records, routing, verdicts, switch)"
```

---

### Task 12: Dashboard UI (selection, comparison, banner, switch)

**Files:**
- Create: `apps/dashboard/app/layout.tsx`, `apps/dashboard/app/page.tsx`, `apps/dashboard/components/CandidatePicker.tsx`, `apps/dashboard/components/ComparisonList.tsx`, `apps/dashboard/components/VerdictBanner.tsx`

**Interfaces:**
- Consumes: the API routes (Task 11), types from `@upstash/box-gateway`.
- Produces: a single-page dashboard that (a) shows the current agent + lets you add/remove candidates, (b) shows a per-candidate verdict banner with a Switch button, (c) lists tasks with current-vs-each-candidate rows.

- [ ] **Step 1: Write the root layout**

Create `apps/dashboard/app/layout.tsx`:
```tsx
export const metadata = { title: "box-gateway" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "ui-sans-serif, system-ui", margin: 0, background: "#0b0b0c", color: "#e8e8ea" }}>
        <main style={{ maxWidth: 980, margin: "0 auto", padding: 24 }}>{children}</main>
      </body>
    </html>
  );
}
```

- [ ] **Step 2: Write the verdict banner**

Create `apps/dashboard/components/VerdictBanner.tsx`:
```tsx
"use client";
import type { AgentConfig, Verdict } from "@upstash/box-gateway";

export function VerdictBanner({ verdict, onSwitch }: { verdict: Verdict; onSwitch: (c: AgentConfig) => void }) {
  const c = verdict.candidate;
  return (
    <div style={{
      border: `1px solid ${verdict.safe ? "#2f6f43" : "#5a4b23"}`,
      background: verdict.safe ? "#10331e" : "#2a2413",
      borderRadius: 10, padding: 14, marginBottom: 10,
      display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12,
    }}>
      <div>
        <strong>{c.harness}</strong> <span style={{ opacity: 0.7 }}>{c.model}</span>
        <div style={{ fontSize: 13, opacity: 0.85, marginTop: 4 }}>
          {verdict.tasks} tasks · win-rate {(verdict.winRate * 100).toFixed(0)}% ·
          {" "}cost {verdict.meanCostDeltaUsd >= 0 ? "+" : ""}${verdict.meanCostDeltaUsd.toFixed(2)}/task ·
          {" "}speed {verdict.meanSpeedDeltaMs >= 0 ? "+" : ""}{Math.round(verdict.meanSpeedDeltaMs)}ms
        </div>
        <div style={{ fontSize: 13, marginTop: 4, color: verdict.safe ? "#7fe0a0" : "#e0c97f" }}>
          {verdict.safe ? "✓ Safe to switch" : `Blocked: ${verdict.blockers.join(", ")}`}
        </div>
      </div>
      <button
        disabled={!verdict.safe}
        onClick={() => onSwitch(c)}
        style={{
          padding: "8px 14px", borderRadius: 8, border: "none", cursor: verdict.safe ? "pointer" : "not-allowed",
          background: verdict.safe ? "#3a8f5a" : "#333", color: "#fff", fontWeight: 600,
        }}
      >
        Switch
      </button>
    </div>
  );
}
```

- [ ] **Step 3: Write the candidate picker**

Create `apps/dashboard/components/CandidatePicker.tsx`:
```tsx
"use client";
import { useState } from "react";
import type { AgentConfig, Harness, RoutingConfig } from "@upstash/box-gateway";

const HARNESSES: Harness[] = ["claude-code", "codex", "opencode"];

export function CandidatePicker({ routing, onSave }: { routing: RoutingConfig | null; onSave: (c: AgentConfig[]) => void }) {
  const [candidates, setCandidates] = useState<AgentConfig[]>(routing?.candidates ?? []);
  const [harness, setHarness] = useState<Harness>("codex");
  const [model, setModel] = useState("openai/gpt-5-codex");

  return (
    <section style={{ border: "1px solid #26262a", borderRadius: 10, padding: 16, marginBottom: 20 }}>
      <div style={{ marginBottom: 8 }}>
        <span style={{ opacity: 0.7 }}>Current agent:</span>{" "}
        <strong>{routing?.active.harness ?? "—"}</strong> <span style={{ opacity: 0.7 }}>{routing?.active.model}</span>
      </div>
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 10 }}>
        <select value={harness} onChange={(e) => setHarness(e.target.value as Harness)}>
          {HARNESSES.map((h) => <option key={h} value={h}>{h}</option>)}
        </select>
        <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="model id" style={{ flex: 1 }} />
        <button onClick={() => setCandidates((cs) => [...cs, { harness, model }])}>Add candidate</button>
      </div>
      <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
        {candidates.map((c, i) => (
          <li key={`${c.harness}:${c.model}`} style={{ display: "flex", gap: 8, marginBottom: 6 }}>
            <span style={{ flex: 1 }}>{c.harness} · {c.model}</span>
            <button onClick={() => setCandidates((cs) => cs.filter((_, j) => j !== i))}>remove</button>
          </li>
        ))}
      </ul>
      <button onClick={() => onSave(candidates)} style={{ marginTop: 8, fontWeight: 600 }}>Save candidates</button>
    </section>
  );
}
```

- [ ] **Step 4: Write the comparison list**

Create `apps/dashboard/components/ComparisonList.tsx`:
```tsx
"use client";
import type { TaskRecord } from "@upstash/box-gateway";

export function ComparisonList({ records }: { records: TaskRecord[] }) {
  if (records.length === 0) return <p style={{ opacity: 0.6 }}>No tasks shadowed yet.</p>;
  return (
    <div>
      {records.map((r) => (
        <div key={r.id} style={{ border: "1px solid #26262a", borderRadius: 10, padding: 14, marginBottom: 12 }}>
          <div style={{ fontSize: 13, opacity: 0.85, marginBottom: 8 }}>“{r.prompt}”</div>
          <Row label={`current · ${r.current.config.harness}`} rung={r.current.objective.rung}
               cost={r.current.costUsd} ms={r.current.latencyMs} />
          {r.candidates.map((c) => (
            <Row key={c.outcome.config.harness + c.outcome.config.model}
                 label={`${c.outcome.config.harness} · ${c.outcome.config.model}`}
                 rung={c.outcome.objective.rung} cost={c.outcome.costUsd} ms={c.outcome.latencyMs}
                 winner={c.eval.winner} rationale={c.eval.rationale} regression={c.eval.objectiveRegression} />
          ))}
        </div>
      ))}
    </div>
  );
}

function Row(props: {
  label: string; rung: string; cost: number; ms: number;
  winner?: "current" | "candidate" | "tie"; rationale?: string; regression?: boolean;
}) {
  const tag = props.winner === "candidate" ? "✓ won" : props.winner === "tie" ? "= tie" : props.winner ? "· lost" : "";
  return (
    <div style={{ display: "flex", gap: 12, fontSize: 13, padding: "4px 0", borderTop: "1px solid #1c1c1f" }}>
      <span style={{ width: 260 }}>{props.label}</span>
      <span style={{ width: 110 }}>rung: {props.rung}</span>
      <span style={{ width: 90 }}>${props.cost.toFixed(2)}</span>
      <span style={{ width: 80 }}>{Math.round(props.ms)}ms</span>
      <span style={{ flex: 1, color: props.regression ? "#e08080" : props.winner === "candidate" ? "#7fe0a0" : "#aaa" }}>
        {props.regression ? "⚠ objective regression" : tag} {props.rationale ? `— ${props.rationale}` : ""}
      </span>
    </div>
  );
}
```

- [ ] **Step 5: Write the page**

Create `apps/dashboard/app/page.tsx`:
```tsx
"use client";
import { useCallback, useEffect, useState } from "react";
import type { AgentConfig, RoutingConfig, TaskRecord, Verdict } from "@upstash/box-gateway";
import { CandidatePicker } from "../components/CandidatePicker";
import { ComparisonList } from "../components/ComparisonList";
import { VerdictBanner } from "../components/VerdictBanner";

export default function Page() {
  const [routing, setRouting] = useState<RoutingConfig | null>(null);
  const [verdicts, setVerdicts] = useState<Verdict[]>([]);
  const [records, setRecords] = useState<TaskRecord[]>([]);

  const refresh = useCallback(async () => {
    const [routeRes, recRes] = await Promise.all([fetch("/api/routing"), fetch("/api/records")]);
    const routeJson = await routeRes.json();
    const recJson = await recRes.json();
    setRouting(routeJson.routing);
    setVerdicts(routeJson.verdicts);
    setRecords(recJson.records);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const saveCandidates = async (candidates: AgentConfig[]) => {
    await fetch("/api/routing", { method: "POST", body: JSON.stringify({ action: "set-candidates", candidates }) });
    await refresh();
  };
  const doSwitch = async (candidate: AgentConfig) => {
    await fetch("/api/routing", { method: "POST", body: JSON.stringify({ action: "switch", candidate }) });
    await refresh();
  };

  return (
    <div>
      <h1 style={{ fontSize: 22, marginBottom: 4 }}>box-gateway</h1>
      <p style={{ opacity: 0.6, marginTop: 0 }}>Shadow-eval your coding agents. Switch when it’s safe.</p>
      <CandidatePicker routing={routing} onSave={saveCandidates} />
      <h2 style={{ fontSize: 16 }}>Verdicts</h2>
      {verdicts.length === 0 ? <p style={{ opacity: 0.6 }}>Add a candidate to start.</p>
        : verdicts.map((v) => <VerdictBanner key={v.candidate.harness + v.candidate.model} verdict={v} onSwitch={doSwitch} />)}
      <h2 style={{ fontSize: 16, marginTop: 24 }}>Tasks</h2>
      <ComparisonList records={records} />
    </div>
  );
}
```

- [ ] **Step 6: Build the dashboard**

Run: `npm run build -w box-gateway-dashboard`
Expected: Next build succeeds (all components + page compile).

- [ ] **Step 7: Commit**

```bash
git add apps/dashboard/app/layout.tsx apps/dashboard/app/page.tsx apps/dashboard/components
git commit -m "feat: dashboard UI (candidate picker, verdict banners, comparison list)"
```

---

## Wiring notes (for the demo, not a task)

To run the loop end-to-end in a demo script: create the current Box with the incumbent harness, clone the sample repo, `npm install`, take a start snapshot, construct `new Gateway({ currentBox, store: new Store(Redis.fromEnv()), judge: createAnthropicJudge(new Anthropic()), boxFactory: createFromSnapshotFactory(snap.id), objectiveOpts: { testPathspec: "'**/*.test.*'" } })`, then call `gateway.run({ prompt })` for each task. Point the dashboard at the same Upstash Redis (`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`) and it will render records, verdicts, and the switch control.

## Verification checklist (run after the last task)

- [ ] `npm test -w @upstash/box-gateway` — all unit tests green (objective, verdict, judge, evaluator, store, gateway).
- [ ] `npm run typecheck -w @upstash/box-gateway` — no type errors.
- [ ] `npm run build -w box-gateway-dashboard` — Next build succeeds.
- [ ] (Optional, costs Box minutes) `RUN_BOX_IT=1 IT_REPO=… IT_REPO_DIR=… npm test -w @upstash/box-gateway -- integration` — one real fork→run→score cycle passes.
