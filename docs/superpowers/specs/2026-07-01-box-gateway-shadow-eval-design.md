# box-gateway — Shadow Eval Gateway (POC design)

**Date:** 2026-07-01
**Status:** Approved design, pre-implementation
**Scope:** Demo / POC (thinnest convincing end-to-end slice)

## 1. Problem & Idea

Model and agent-harness churn is constant, but teams don't switch because there's no
safe way to know whether a new model/agent makes their app *better* or quietly *worse*.

`box-gateway` is a thin wrapper around Upstash Box's agent SDK. It runs your **incumbent**
agent in production untouched, **shadows** the identical task to a **candidate**
harness/model in an isolated Box forked from the same snapshot, scores both with a
**hybrid eval**, and surfaces quality / cost / speed side-by-side with a "safe to switch?"
verdict. Switching is a config flip, not a code edit.

Comparable product: inference.net's Inference Gateway. Difference: they operate at the
**completion** level (mirror one chat completion, judge the response). We operate at the
**agent** level (replay a whole multi-turn, tool-using task in an isolated Box, compare the
final outcome). Box is the natural substrate: its **snapshot** primitive gives true
apples-to-apples replay, and its isolation lets us shadow agents with side effects (writing
files, running commands) without touching prod resources.

## 2. Decisions (locked during brainstorming)

| Decision | Choice |
|---|---|
| Primary unit of traffic | **Agents** (multi-turn tasks), replayed via Box |
| SDK integration model | **Wrap the agent call** (captures prompt + start snapshot + prod outcome at one point) |
| Eval method | **Hybrid**: objective checks + LLM-judge, fused; objective regressions are a hard block |
| Build scope | **Demo / POC** |
| Stack | **TypeScript everywhere** — SDK (TS), UI (Next.js/React), state (Upstash Redis) |
| Concrete objective signal | Coding task + `npm test` / `npm run build` pass/fail + git diff size |
| Demo matchup | Incumbent: **Claude Code** · Candidate: **Codex** |

## 3. Data Flow (one task)

```
customer calls gateway.run({ prompt })
  │
  ├─ 1. snapshot start state         → box.snapshot()        (the fork point)
  ├─ 2. run INCUMBENT agent          → box.agent.run()
  ├─ 3. objective checks (incumbent) → box.shell: test/build + git diff
  ├─ 4. return prod result to caller  ◄── caller unblocked here; prod path unaffected
  │
  └─ (background, non-blocking)
       5. Box.fromSnapshot(start)     → identical starting disk
       6. run CANDIDATE agent         → box.agent.run() (other harness/model)
       7. objective checks (candidate)
       8. Evaluator: objective + LLM-judge → combined score, winner, rationale
       9. persist TaskRecord to Upstash Redis
```

UI reads records → aggregate win-rate, cost Δ, speed Δ, safe-to-switch banner.

The caller is **never blocked** on the shadow path. In the POC the shadow runs as an
in-process background promise kicked off before `run()` returns the prod result.

## 4. Components

Each unit has one purpose, a defined interface, and is understandable/testable in isolation.

### 4.1 `Gateway` (SDK entry point — `@upstash/box-gateway`)
- Wraps Box. `run({ prompt, options })` executes the **incumbent** agent, returns its result
  immediately, and fires the shadow in the background.
- Reads the **active** harness/model from the routing config (`Store`) so that flipping the
  active config makes subsequent `run()` calls use the (former) candidate as prod — **no code
  change at the call site**.
- Depends on: `ShadowRunner`, `Store`, Box SDK.

### 4.2 `ShadowRunner`
- Given the start snapshot id + prompt + candidate config: `Box.fromSnapshot(startId)` →
  `box.agent.run()` with the candidate harness/model → captures `result`, `cost.totalUsd`,
  wall-clock `latencyMs`, and runs objective checks in that Box.
- Pure I/O against Box; no scoring logic.
- Depends on: Box SDK, objective-check helper.

### 4.3 `Evaluator`
- Input: two `RunOutcome`s (incumbent, candidate). Output: `EvalResult`.
- **Objective score**: derived from `testsPassed` / `built` / `diffLines` (via `box.shell` +
  git, captured during each run).
- **Judge score**: LLM-judge compares candidate vs incumbent `result` against a **fixed
  per-task-type rubric** (POC) and returns a preference + rationale.
- **Fusion**: `combined = w_obj * objectiveScore + w_judge * judgeScore`.
- **Hard guardrail**: if any objective signal regresses (e.g. incumbent tests passed but
  candidate tests fail, or candidate didn't build), `winner` cannot be `candidate` and the
  task cannot contribute to a "safe to switch" verdict, regardless of judge score.
- Pure/deterministic given fixtures (judge call is injectable) → **unit-testable without a
  live Box**.

### 4.4 `Store` (Upstash Redis)
- Persists `TaskRecord`s and the routing config `{ active, candidate }`.
- Provides aggregate reads for the UI (list records, compute win-rate / cost Δ / speed Δ).
- Small typed wrapper over `@upstash/redis`.

### 4.5 UI (Next.js dashboard)
- **Comparison list**: per-task incumbent vs candidate (result summary, cost, latency,
  objective signals, judge rationale, winner).
- **Aggregate panel**: candidate win-rate, mean cost Δ, mean speed Δ over N tasks.
- **Safe-to-switch banner**: verdict computed from thresholds (see §6).
- **Switch button**: writes routing config (`active := candidate`) via an API route → `Store`.

## 5. Key Data Shapes

```ts
type AgentConfig = { harness: "claude-code" | "codex"; model: string };

type ObjectiveSignals = {
  testsPassed?: boolean;
  built?: boolean;
  diffLines?: number;
};

type RunOutcome = {
  config: AgentConfig;
  result: string;        // agent final result text
  costUsd: number;       // run.cost.totalUsd
  latencyMs: number;     // wall-clock
  objective: ObjectiveSignals;
};

type EvalResult = {
  objectiveScore: number;   // 0..1
  judgeScore: number;       // 0..1 (candidate preference)
  combined: number;         // 0..1
  winner: "incumbent" | "candidate" | "tie";
  rationale: string;        // judge explanation
  objectiveRegression: boolean; // guardrail flag
};

type TaskRecord = {
  id: string;
  prompt: string;
  ts: number;
  incumbent: RunOutcome;
  candidate: RunOutcome;
  eval: EvalResult;
};

type RoutingConfig = {
  active: AgentConfig;
  candidate: AgentConfig;
};
```

## 6. Safe-to-Switch Verdict

Over the last N task records (N configurable, small default for the demo):
- candidate win-rate ≥ `winRateThreshold`, **and**
- **zero objective regressions**, **and**
- cost Δ and speed Δ within acceptable bounds (candidate not drastically slower/costlier).

If all hold → banner shows **"Safe to switch"**. Otherwise shows what's blocking (e.g.
"2 objective regressions", "win-rate 40% < 60%"). Thresholds are simple constants in the POC.

## 7. Objective Checks (POC concreteness)

For the coding task type on a sample repo, inside each Box run:
- `box.shell` runs a fixed command set: `npm test`, `npm run build` → capture pass/fail.
- git diff line count (via Box's git module) → `diffLines`.

These are the trustworthy floor; the judge only adds subjective quality on top of them.

## 8. Deliberately Out of Scope (POC — YAGNI)

- **Multiple task types** — one coding task type only.
- **Multi-tenant / auth** — single tenant.
- **Multiple candidates** — one candidate at a time.
- **RLM auto-generated rubrics from live traffic** — POC uses a fixed per-task-type rubric;
  auto-rubric generation is a v1 stretch.
- **QStash-backed async + retries** — POC uses an in-process background promise.
- **Slack notifications** — v1 upgrade; POC surfaces the verdict in the UI banner only.
- **Explicit-submit / proxy integration modes** — POC ships the wrapper integration only.

## 9. Testing Strategy

- `Evaluator` and `Store` are unit-tested with fixture `RunOutcome`s / records — **no live
  Box, no burned minutes**. The judge call is injected so scoring is deterministic in tests.
- Verdict logic (§6) unit-tested against crafted record sets (regression case, low-win-rate
  case, healthy case).
- One **integration test behind a flag** exercises a single real Box shadow run end-to-end
  (snapshot → fork → candidate run → objective checks) to validate the Box wiring.

## 10. Productionization Path (noted, not built)

Wrapper is the primary integration; explicit-submit is the escape hatch for teams that won't
change their call site. v1 adds: multi-tenant + auth, QStash for durable async shadowing,
Slack notify, multiple candidates/task types, and RLM-driven rubric generation from live
traffic.
