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
| Incumbent & candidates | Selected in the **UI**: incumbent = what you run today (e.g. Claude Code); candidates = one or more harnesses/models you want to try (e.g. Codex, OpenCode) |
| Candidate fan-out | **Multiple candidates run in parallel** per task — each in its own Box forked from the same snapshot (leans on Box's parallel-testing strength) |

## 3. Data Flow (one task)

```
customer calls gateway.run({ prompt })
  │
  ├─ 1. snapshot start state         → box.snapshot()        (the fork point)
  ├─ 2. run INCUMBENT agent          → box.agent.run()
  ├─ 3. objective checks (incumbent) → box.shell: test/build + git diff
  ├─ 4. return prod result to caller  ◄── caller unblocked here; prod path unaffected
  │
  └─ (background, non-blocking — fan out over ALL selected candidates in parallel)
       for each candidate C:
         5. Box.fromSnapshot(start)     → identical starting disk
         6. run candidate C agent       → box.agent.run() (C's harness/model)
         7. objective checks (candidate C)
         8. Evaluator: objective + LLM-judge (C vs incumbent) → score, winner, rationale
       9. persist one TaskRecord (incumbent + all candidate results) to Upstash Redis
```

UI reads records → per-candidate aggregate win-rate, cost Δ, speed Δ, safe-to-switch banner.

The caller is **never blocked** on the shadow path. In the POC the shadow runs as an
in-process background promise kicked off before `run()` returns the prod result.

## 4. Components

Each unit has one purpose, a defined interface, and is understandable/testable in isolation.

### 4.1 `Gateway` (SDK entry point — `@upstash/box-gateway`)
- Wraps Box. `run({ prompt, options })` executes the **incumbent** agent, returns its result
  immediately, and fires shadows for **every selected candidate** in the background.
- Reads the **active** harness/model and the **candidate list** from the routing config
  (`Store`) so that flipping the active config makes subsequent `run()` calls use the chosen
  (former) candidate as prod — **no code change at the call site**.
- Depends on: `ShadowRunner`, `Store`, Box SDK.

### 4.2 `ShadowRunner`
- Given the start snapshot id + prompt + **one** candidate config: `Box.fromSnapshot(startId)`
  → `box.agent.run()` with that harness/model → captures `result`, `cost.totalUsd`,
  wall-clock `latencyMs`, and runs objective checks in that Box.
- The Gateway invokes it **once per candidate, concurrently** (`Promise.all` over the
  candidate list); each run is fully isolated in its own forked Box.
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
- Persists `TaskRecord`s and the routing config `{ active, candidates }`.
- Provides aggregate reads for the UI (list records, compute per-candidate win-rate /
  cost Δ / speed Δ).
- Small typed wrapper over `@upstash/redis`.

### 4.5 UI (Next.js dashboard)
- **Setup / selection**: pick the **incumbent** (what you run today) and **add one or more
  candidates** (harness + model) to shadow. Writes the candidate list to routing config.
- **Comparison list**: per-task, incumbent vs **each candidate** (result summary, cost,
  latency, objective signals, judge rationale, winner) — an N-way row.
- **Aggregate panel**: per-candidate win-rate, mean cost Δ, mean speed Δ over N tasks;
  candidates ranked so the strongest is obvious.
- **Safe-to-switch banner**: per-candidate verdict (see §6).
- **Switch button**: promotes a chosen candidate to incumbent — writes routing config
  (`active := <that candidate>`) via an API route → `Store`. The promoted candidate is
  removed from the candidate list; the rest stay under evaluation.

## 5. Key Data Shapes

```ts
type AgentConfig = { harness: "claude-code" | "codex" | "opencode"; model: string };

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

type CandidateResult = {
  outcome: RunOutcome;
  eval: EvalResult;   // this candidate scored against the incumbent
};

type TaskRecord = {
  id: string;
  prompt: string;
  ts: number;
  incumbent: RunOutcome;
  candidates: CandidateResult[];   // one entry per selected candidate
};

type RoutingConfig = {
  active: AgentConfig;         // the incumbent used in prod
  candidates: AgentConfig[];   // all candidates currently being shadowed
};
```

## 6. Safe-to-Switch Verdict

Computed **per candidate** over the last N task records (N configurable, small default for
the demo). For a given candidate:
- win-rate vs incumbent ≥ `winRateThreshold`, **and**
- **zero objective regressions**, **and**
- cost Δ and speed Δ within acceptable bounds (candidate not drastically slower/costlier).

If all hold → that candidate's banner shows **"Safe to switch"**. Otherwise it shows what's
blocking (e.g. "2 objective regressions", "win-rate 40% < 60%"). When multiple candidates are
safe, they're ranked by combined score so the best promotion target is obvious. Thresholds
are simple constants in the POC.

## 7. Objective Checks (POC concreteness)

For the coding task type on a sample repo, inside each Box run:
- `box.shell` runs a fixed command set: `npm test`, `npm run build` → capture pass/fail.
- git diff line count (via Box's git module) → `diffLines`.

These are the trustworthy floor; the judge only adds subjective quality on top of them.

## 8. Deliberately Out of Scope (POC — YAGNI)

- **Multiple task types** — one coding task type only.
- **Multi-tenant / auth** — single tenant.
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
Slack notify, multiple task types, and RLM-driven rubric generation from live traffic.
