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
