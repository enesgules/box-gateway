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
