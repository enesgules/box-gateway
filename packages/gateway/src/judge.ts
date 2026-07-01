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
