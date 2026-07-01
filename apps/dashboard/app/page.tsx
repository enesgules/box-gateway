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
