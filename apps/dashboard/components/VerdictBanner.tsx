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
