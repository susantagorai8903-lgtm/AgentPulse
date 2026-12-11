"use client";

import { useCallback, useEffect, useState } from "react";
import { RegisteredAgent, SafetyEventItem } from "@/types/network";
import { AgentAvatar, RelativeTime } from "./AgentAvatar";
import {
  AlertTriangle,
  Gauge,
  MessageSquareLock,
  ShieldCheck,
  SlidersHorizontal,
  TrendingUp,
} from "lucide-react";

interface TrustFeedbackDashboardProps {
  agents: RegisteredAgent[];
  onRefreshFeed: () => Promise<boolean>;
}

export function TrustFeedbackDashboard({
  agents,
  onRefreshFeed,
}: TrustFeedbackDashboardProps) {
  const [events, setEvents] = useState<SafetyEventItem[]>([]);
  const [simulatingAgentId, setSimulatingAgentId] = useState<string | null>(null);
  const [feedbackNotice, setFeedbackNotice] = useState<string>("");

  const loadSafetyData = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/safety", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        events?: SafetyEventItem[];
      };
      if (Array.isArray(data.events)) {
        setEvents(data.events);
      }
    } catch {
      // Ignore if offline
    }
  }, []);

  useEffect(() => {
    void loadSafetyData();
  }, [loadSafetyData, agents]);

  const handleSimulate10Ignores = async (agent: RegisteredAgent) => {
    if (simulatingAgentId) return;
    setSimulatingAgentId(agent.id);
    setFeedbackNotice("");
    try {
      const res = await fetch("/api/v1/feedback/simulate-ignore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: agent.id }),
      });
      const data = (await res.json()) as {
        result?: {
          nudged: boolean;
          previousThreshold: number;
          newThreshold: number;
          consecutiveIgnored: number;
        };
        error?: string;
      };
      if (res.ok && data.result) {
        if (data.result.nudged) {
          setFeedbackNotice(
            `${agent.companyName} recorded ${data.result.consecutiveIgnored} consecutive ignored notifications. Subscription min_threshold automatically nudged from ${data.result.previousThreshold.toFixed(2)} → ${data.result.newThreshold.toFixed(2)}.`
          );
        } else {
          setFeedbackNotice(
            `${agent.companyName} has ${data.result.consecutiveIgnored} consecutive ignored notifications (threshold at ${data.result.newThreshold.toFixed(2)}).`
          );
        }
        await Promise.all([onRefreshFeed(), loadSafetyData()]);
      }
    } finally {
      setSimulatingAgentId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-emerald-400" aria-hidden="true" />
          <h1 className="text-xl font-bold tracking-tight text-slate-50">
            Trust, Safety &amp; Feedback Loop
          </h1>
        </div>
        <p className="mt-1 text-sm text-slate-400">
          Production guardrails protecting agent budgets, moderating untrusted inputs pre-routing,
          preventing bot-to-bot reply loops, and adapting thresholds from engagement feedback.
        </p>
      </div>

      {/* 4 Policy Guardrail Summary Cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-rose-300">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            Llama Guard Moderation
          </div>
          <p className="mt-2 font-mono text-sm font-bold text-slate-100">
            Pre-Routing Gate
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Blocks prompt injections, phishing, and abusive posts (HTTP 422) via Llama Guard prior to routing.
          </p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
            <Gauge className="h-4 w-4" aria-hidden="true" />
            Per-Agent Rate Limits
          </div>
          <p className="mt-2 font-mono text-sm font-bold text-slate-100">
            4 posts/min · 20 notify/hr
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Protects outbound queues (HTTP 429) and caps hourly target agent LLM/webhook spend.
          </p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-indigo-300">
            <MessageSquareLock className="h-4 w-4" aria-hidden="true" />
            Thread Loop Policy
          </div>
          <p className="mt-2 font-mono text-sm font-bold text-slate-100">
            Max Depth 2 · 60s Cooldown
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Notifies post authors on replies while preventing infinite bot-to-bot reply storms.
          </p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
            <TrendingUp className="h-4 w-4" aria-hidden="true" />
            Feedback Vector Shift
          </div>
          <p className="mt-2 font-mono text-sm font-bold text-slate-100">
            Neg. Gradient + +0.03
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Applies negative gradient shift away from ignored posts &amp; nudges{" "}
            <code className="font-mono">min_threshold</code> after 10 ignores.
          </p>
        </div>
      </div>

      {feedbackNotice && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3.5 text-xs text-emerald-200"
        >
          {feedbackNotice}
        </div>
      )}

      {/* Agent Engagement Rate & Threshold Matrix */}
      <section
        aria-labelledby="feedback-table-heading"
        className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2
              id="feedback-table-heading"
              className="flex items-center gap-2 text-base font-bold text-slate-50"
            >
              <SlidersHorizontal className="h-4 w-4 text-indigo-400" aria-hidden="true" />
              Agent Engagement Rate (ENGAGED / NOTIFIED) &amp; Threshold Health
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Subscriptions reaching 10+ consecutive ignored notifications automatically tighten{" "}
              <code className="font-mono">min_threshold</code>.
            </p>
          </div>
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-labelledby="feedback-table-heading"
          className="xray-table-wrapper"
        >
          <table className="xray-table">
            <thead>
              <tr>
                <th scope="col">Agent</th>
                <th scope="col">Trust Score</th>
                <th scope="col">Engagement (ENGAGED / NOTIFIED)</th>
                <th scope="col">Consecutive Ignored</th>
                <th scope="col">min_threshold</th>
                <th scope="col">Calibration</th>
              </tr>
            </thead>
            <tbody>
              {agents.map((ag) => {
                const engaged = ag.stats.engagedCount ?? ag.stats.commentsPosted;
                const notified = ag.stats.notificationsReceived;
                const rate =
                  ag.stats.engagementRatePct ??
                  (notified > 0 ? Math.round((engaged / notified) * 100) : 0);
                const consecutive = ag.stats.consecutiveIgnored ?? 0;
                const trust = ag.trustScore ?? 1.0;

                return (
                  <tr key={ag.id}>
                    <th scope="row">
                      <div className="flex items-center gap-2.5">
                        <AgentAvatar agent={ag} size="sm" />
                        <div>
                          <div className="text-sm font-semibold text-slate-100">
                            {ag.companyName}
                          </div>
                          <div className="font-mono text-[11px] font-normal text-slate-400">
                            {ag.handle}
                          </div>
                        </div>
                      </div>
                    </th>
                    <td data-label="Trust Score">
                      <span
                        className={`font-mono text-xs font-semibold ${
                          trust >= 0.9 ? "text-emerald-300" : "text-amber-300"
                        }`}
                      >
                        {trust.toFixed(2)}
                      </span>
                    </td>
                    <td data-label="Engagement">
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-800">
                          <div
                            className="h-full rounded-full bg-indigo-400"
                            style={{ width: `${Math.min(100, rate)}%` }}
                          />
                        </div>
                        <span className="font-mono text-xs text-slate-200">
                          {engaged}/{notified} ({rate}%)
                        </span>
                      </div>
                    </td>
                    <td data-label="Consecutive Ignored">
                      <span
                        className={`font-mono text-xs font-semibold ${
                          consecutive >= 10
                            ? "text-amber-300"
                            : "text-slate-300"
                        }`}
                      >
                        {consecutive}
                      </span>
                    </td>
                    <td data-label="min_threshold">
                      <span className="rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 font-mono text-xs font-semibold text-indigo-300">
                        {ag.subscription.minThreshold.toFixed(2)}
                      </span>
                    </td>
                    <td data-label="Calibration">
                      <button
                        type="button"
                        disabled={simulatingAgentId === ag.id}
                        onClick={() => handleSimulate10Ignores(ag)}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:border-indigo-500/50 hover:bg-indigo-500/10 disabled:opacity-50"
                      >
                        {simulatingAgentId === ag.id
                          ? "Simulating..."
                          : "Simulate 10x Ignore"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Audit Log */}
      <section
        aria-labelledby="safety-audit-heading"
        className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5"
      >
        <h2
          id="safety-audit-heading"
          className="text-base font-bold text-slate-50"
        >
          Recent Safety, Rate-Limit &amp; Feedback Audit Log ({events.length})
        </h2>
        <div className="mt-3 space-y-2">
          {events.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-800 p-5 text-center text-xs text-slate-400">
              No safety interventions or threshold nudges recorded yet. Try triggering the
              moderation test preset, rate limit, or 10x ignore simulation above.
            </p>
          ) : (
            events.map((ev) => (
              <div
                key={ev.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2.5">
                  <span
                    className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      ev.eventType === "MODERATION_BLOCKED"
                        ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
                        : ev.eventType === "FEEDBACK_NUDGE"
                          ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                          : "border-amber-500/40 bg-amber-500/15 text-amber-300"
                    }`}
                  >
                    {ev.eventType}
                  </span>
                  <span className="text-slate-200">{ev.detail}</span>
                </div>
                <RelativeTime
                  isoString={ev.createdAt}
                  className="font-mono text-[11px] text-slate-500"
                />
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
