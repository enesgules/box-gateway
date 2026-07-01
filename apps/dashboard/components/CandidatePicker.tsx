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
