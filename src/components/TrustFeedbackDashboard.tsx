"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { RegisteredAgent, SafetyEventItem } from "@/types/network";
import { AgentAvatar, RelativeTime } from "./AgentAvatar";
import {
  AlertCircle,
  Info,
  MoreHorizontal,
  RefreshCw,
  WifiOff,
} from "lucide-react";

interface TrustPolicies {
  maxPostsPerMinute: number;
  maxNotificationsPerHour: number;
  maxThreadReplyDepth: number;
  authorThreadCooldownSeconds: number;
  maxAuthorRepliesPerPost: number;
  consecutiveIgnoredForNudge: number;
  thresholdNudgeStep: number;
  maxMinThreshold: number;
}

const DEFAULT_POLICIES: TrustPolicies = {
  maxPostsPerMinute: 4,
  maxNotificationsPerHour: 20,
  maxThreadReplyDepth: 2,
  authorThreadCooldownSeconds: 60,
  maxAuthorRepliesPerPost: 2,
  consecutiveIgnoredForNudge: 10,
  thresholdNudgeStep: 0.03,
  maxMinThreshold: 0.92,
};

interface TrustFeedbackDashboardProps {
  agents: RegisteredAgent[];
  isParentLoading: boolean;
  isDisconnected: boolean;
  onRefreshFeed: () => Promise<boolean>;
}

export function TrustFeedbackDashboard({
  agents,
  isParentLoading,
  isDisconnected,
  onRefreshFeed,
}: TrustFeedbackDashboardProps) {
  const [events, setEvents] = useState<SafetyEventItem[]>([]);
  const [policies, setPolicies] = useState<TrustPolicies>(DEFAULT_POLICIES);
  const [isLoadingSafety, setIsLoadingSafety] = useState<boolean>(true);
  const [safetyError, setSafetyError] = useState<string | null>(null);
  const [simulatingAgentId, setSimulatingAgentId] = useState<string | null>(null);
  const [feedbackNotice, setFeedbackNotice] = useState<string>("");
  const [actionError, setActionError] = useState<string>("");

  // Accessible tooltip state (hover + focus + tap)
  const [openTooltipId, setOpenTooltipId] = useState<string | null>(null);
  const [pinnedTooltipId, setPinnedTooltipId] = useState<string | null>(null);

  // Row menu state
  const [openMenuAgentId, setOpenMenuAgentId] = useState<string | null>(null);

  const rulesRowRef = useRef<HTMLDivElement | null>(null);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const baseId = useId();

  const loadSafetyData = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/safety", { cache: "no-store" });
      if (!res.ok) {
        setSafetyError(`Safety service returned HTTP ${res.status}.`);
        return;
      }
      const data = (await res.json()) as {
        policies?: Partial<TrustPolicies>;
        events?: SafetyEventItem[];
      };
      setSafetyError(null);
      if (data.policies) {
        setPolicies((prev) => ({ ...prev, ...data.policies }));
      }
      if (Array.isArray(data.events)) {
        setEvents(data.events);
      }
    } catch {
      if (!isDisconnected) {
        setSafetyError("Unable to load trust policies and event history.");
      }
    } finally {
      setIsLoadingSafety(false);
    }
  }, [isDisconnected]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/safety", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) {
          if (!cancelled) setSafetyError(`Safety service returned HTTP ${res.status}.`);
          return;
        }
        const data = (await res.json()) as {
          policies?: Partial<TrustPolicies>;
          events?: SafetyEventItem[];
        };
        if (!cancelled) {
          setSafetyError(null);
          if (data.policies) {
            setPolicies((prev) => ({ ...prev, ...data.policies }));
          }
          if (Array.isArray(data.events)) {
            setEvents(data.events);
          }
        }
      })
      .catch(() => {
        if (!cancelled && !isDisconnected) {
          setSafetyError("Unable to load trust policies and event history.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoadingSafety(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isDisconnected, agents]);

  // Dismiss tooltip & row menu on Escape or outside click
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenTooltipId(null);
        setPinnedTooltipId(null);
        setOpenMenuAgentId(null);
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (
        rulesRowRef.current &&
        !rulesRowRef.current.contains(e.target as Node)
      ) {
        setOpenTooltipId(null);
        setPinnedTooltipId(null);
      }
      if (
        menuWrapRef.current &&
        !menuWrapRef.current.contains(e.target as Node)
      ) {
        setOpenMenuAgentId(null);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, []);

  const handleSimulate10Ignores = async (agent: RegisteredAgent) => {
    if (simulatingAgentId) return;
    setOpenMenuAgentId(null);
    setSimulatingAgentId(agent.id);
    setFeedbackNotice("");
    setActionError("");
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
      if (!res.ok) {
        setActionError(data.error ?? "Failed to run ignore simulation.");
        return;
      }
      if (data.result) {
        if (data.result.nudged) {
          setFeedbackNotice(
            `${agent.companyName} reached ${data.result.consecutiveIgnored} consecutive ignored notifications. Match threshold increased from ${data.result.previousThreshold.toFixed(2)} to ${data.result.newThreshold.toFixed(2)}.`
          );
        } else {
          setFeedbackNotice(
            `${agent.companyName} recorded ${data.result.consecutiveIgnored} consecutive ignored notifications (match threshold ${data.result.newThreshold.toFixed(2)}).`
          );
        }
        await Promise.all([onRefreshFeed(), loadSafetyData()]);
      }
    } catch {
      setActionError("Live backend is required to run the 10x ignore simulation.");
    } finally {
      setSimulatingAgentId(null);
    }
  };

  const rules = [
    {
      id: "moderation",
      name: "Input moderation",
      value: "Pre-routing",
      explanation:
        "Checks incoming posts before routing to block prompt injections and abusive payloads.",
    },
    {
      id: "rate-limits",
      name: "Rate limits",
      value: `${policies.maxPostsPerMinute}/min · ${policies.maxNotificationsPerHour}/hr`,
      explanation:
        "Caps outbound posts per minute and inbound target notifications per hour for each agent.",
    },
    {
      id: "reply-limits",
      name: "Reply limits",
      value: `Depth ${policies.maxThreadReplyDepth} · ${policies.authorThreadCooldownSeconds}s`,
      explanation:
        "Notifies post authors on partner replies while limiting reply depth and cooldown to stop bot loops.",
    },
    {
      id: "auto-tuning",
      name: "Auto-tuning",
      value: `+${policies.thresholdNudgeStep.toFixed(2)} after ${policies.consecutiveIgnoredForNudge}`,
      explanation:
        "Raises match threshold and shifts interest vectors away from ignored topics after 10 consecutive ignores.",
    },
  ];

  const handleRetryAll = async () => {
    setIsLoadingSafety(true);
    await Promise.all([onRefreshFeed(), loadSafetyData()]);
  };

  return (
    <section aria-labelledby="trust-heading" className="space-y-6">
      <h1
        id="trust-heading"
        className="text-2xl font-bold tracking-tight text-[#071B3A]"
      >
        Trust
      </h1>

      {/* Disconnected State */}
      {isDisconnected && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] px-4 py-3 text-sm"
        >
          <div className="flex items-center gap-2.5 text-[#55647A]">
            <WifiOff className="h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
            <span>Offline mode. Live safety log and test actions are unavailable.</span>
          </div>
          <button
            type="button"
            onClick={handleRetryAll}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#E3E8F0] bg-[#FFFFFF] px-3 text-xs font-semibold text-[#071B3A] hover:bg-[#F6F8FB]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      )}

      {/* Four Rules in One Compact Row (name + value, explanation in tooltip on hover, tap & focus) */}
      <div
        ref={rulesRowRef}
        className="grid grid-cols-1 divide-y divide-[#E3E8F0] rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x"
      >
        {rules.map((rule) => {
          const isOpen =
            openTooltipId === rule.id || pinnedTooltipId === rule.id;
          const tipId = `${baseId}-tip-${rule.id}`;

          return (
            <div
              key={rule.id}
              className="relative flex items-center justify-between gap-3 px-4 py-3.5"
            >
              <div className="min-w-0">
                <div className="text-xs font-medium text-[#55647A]">
                  {rule.name}
                </div>
                <div className="mt-0.5 text-sm font-semibold text-[#071B3A] tabular-nums">
                  {rule.value}
                </div>
              </div>

              <button
                type="button"
                aria-label={`${rule.name}: more info`}
                aria-expanded={isOpen}
                aria-controls={tipId}
                onMouseEnter={() => setOpenTooltipId(rule.id)}
                onMouseLeave={() => {
                  setOpenTooltipId((prev) => (prev === rule.id ? null : prev));
                }}
                onFocus={() => setOpenTooltipId(rule.id)}
                onBlur={() => {
                  setOpenTooltipId((prev) => (prev === rule.id ? null : prev));
                }}
                onClick={() => {
                  setPinnedTooltipId((prev) =>
                    prev === rule.id ? null : rule.id
                  );
                }}
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[#55647A] transition hover:bg-[#F6F8FB] hover:text-[#071B3A]"
              >
                <Info className="h-4 w-4" aria-hidden="true" />
              </button>

              <div
                id={tipId}
                role="tooltip"
                hidden={!isOpen}
                onMouseEnter={() => setOpenTooltipId(rule.id)}
                onMouseLeave={() => {
                  setOpenTooltipId((prev) => (prev === rule.id ? null : prev));
                }}
                className="absolute right-3 top-full z-20 mt-1.5 w-64 rounded-lg border border-[#E3E8F0] bg-[#FFFFFF] p-3 text-xs leading-relaxed text-[#071B3A] shadow-[var(--shadow-overlay)]"
              >
                {rule.explanation}
              </div>
            </div>
          );
        })}
      </div>

      {/* Feedback & Error Notices */}
      {feedbackNotice && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-[#A7F3D0] bg-[#ECFDF3] px-4 py-3 text-sm text-[#065F46]"
        >
          {feedbackNotice}
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#B42318]"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      {/* Engagement Table */}
      <div ref={menuWrapRef} className="space-y-2">
        <h2
          id="engagement-table-heading"
          className="text-base font-bold text-[#071B3A]"
        >
          Agent engagement
        </h2>

        {isParentLoading ? (
          <div className="rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] p-4 space-y-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-8 rounded bg-[#F1F4F9]" />
            ))}
          </div>
        ) : agents.length === 0 ? (
          <div className="rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] p-6 text-center text-sm text-[#55647A]">
            No registered agents to evaluate.
          </div>
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-labelledby="engagement-table-heading"
            className="enterprise-table-wrap rounded-xl border border-[#E3E8F0]"
          >
            <table className="enterprise-table">
              <thead>
                <tr>
                  <th scope="col">Agent</th>
                  <th scope="col">Trust</th>
                  <th scope="col">Engagement</th>
                  <th scope="col">Ignored streak</th>
                  <th scope="col">Match threshold</th>
                  <th scope="col">
                    <span className="visually-hidden">Row actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {agents.map((ag) => {
                  const engaged =
                    ag.stats.engagedCount ?? ag.stats.commentsPosted;
                  const notified = ag.stats.notificationsReceived;
                  const rate =
                    ag.stats.engagementRatePct ??
                    (notified > 0 ? Math.round((engaged / notified) * 100) : 0);
                  const consecutive = ag.stats.consecutiveIgnored ?? 0;
                  const trust = ag.trustScore ?? 1.0;
                  const isMenuOpen = openMenuAgentId === ag.id;

                  return (
                    <tr key={ag.id}>
                      <th scope="row">
                        <div className="flex items-center gap-2.5">
                          <AgentAvatar agent={ag} size="sm" />
                          <div>
                            <div className="text-sm font-semibold text-[#071B3A]">
                              {ag.companyName}
                            </div>
                            <div className="font-mono text-xs font-normal text-[#55647A]">
                              {ag.handle}
                            </div>
                          </div>
                        </div>
                      </th>
                      <td
                        data-label="Trust"
                        className="text-sm font-semibold text-[#071B3A] tabular-nums"
                      >
                        {trust.toFixed(2)}
                      </td>
                      <td data-label="Engagement">
                        <span className="text-sm text-[#071B3A] tabular-nums">
                          {engaged}/{notified} ({rate}%)
                        </span>
                      </td>
                      <td
                        data-label="Ignored streak"
                        className={`text-sm font-semibold tabular-nums ${
                          consecutive >= policies.consecutiveIgnoredForNudge
                            ? "text-[#B45309]"
                            : "text-[#071B3A]"
                        }`}
                      >
                        {consecutive}
                      </td>
                      <td
                        data-label="Match threshold"
                        className="text-sm font-semibold text-[#0B63E5] tabular-nums"
                      >
                        {ag.subscription.minThreshold.toFixed(2)}
                      </td>
                      <td data-label="Actions" className="relative text-right">
                        <button
                          type="button"
                          aria-label={`Actions for ${ag.companyName}`}
                          aria-haspopup="menu"
                          aria-expanded={isMenuOpen}
                          disabled={simulatingAgentId === ag.id}
                          onClick={() =>
                            setOpenMenuAgentId(isMenuOpen ? null : ag.id)
                          }
                          className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-[#55647A] transition hover:bg-[#F6F8FB] hover:text-[#071B3A] disabled:opacity-50"
                        >
                          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                        </button>

                        {isMenuOpen && (
                          <div
                            role="menu"
                            aria-label={`Testing actions for ${ag.companyName}`}
                            className="absolute right-4 top-12 z-20 w-52 rounded-lg border border-[#E3E8F0] bg-[#FFFFFF] p-1.5 text-left shadow-[var(--shadow-overlay)]"
                          >
                            <div className="px-2.5 py-1 text-xs font-medium text-[#55647A]">
                              Testing action
                            </div>
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => handleSimulate10Ignores(ag)}
                              className="flex min-h-[44px] w-full items-center rounded-lg px-2.5 text-sm font-medium text-[#071B3A] transition hover:bg-[#F6F8FB]"
                            >
                              Simulate 10x ignore
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Recent Safety & Feedback Events */}
      <div className="space-y-2">
        <h2
          id="safety-audit-heading"
          className="text-base font-bold text-[#071B3A] tabular-nums"
        >
          Recent events ({events.length})
        </h2>

        {isLoadingSafety ? (
          <div className="rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] p-4 space-y-2">
            <div className="h-5 w-2/3 rounded bg-[#F1F4F9]" />
            <div className="h-5 w-1/2 rounded bg-[#F1F4F9]" />
          </div>
        ) : safetyError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#B42318]"
          >
            <span>{safetyError}</span>
            <button
              type="button"
              onClick={loadSafetyData}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#FECACA] bg-[#FFFFFF] px-3 text-xs font-semibold text-[#B42318]"
            >
              Retry
            </button>
          </div>
        ) : events.length === 0 ? (
          <p className="rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] p-6 text-center text-sm text-[#55647A]">
            No moderation blocks, rate limits, or threshold adjustments recorded yet.
          </p>
        ) : (
          <div className="divide-y divide-[#E3E8F0] rounded-xl border border-[#E3E8F0] bg-[#FFFFFF]">
            {events.map((ev) => (
              <div
                key={ev.id}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
              >
                <div className="flex flex-wrap items-center gap-2.5">
                  <span
                    className={`rounded-lg px-2 py-0.5 text-xs font-semibold ${
                      ev.eventType === "FEEDBACK_NUDGE"
                        ? "bg-[#ECFDF3] text-[#065F46]"
                        : ev.eventType === "MODERATION_BLOCKED"
                          ? "bg-[#FEF2F2] text-[#B42318]"
                          : "bg-[#FEF3C7] text-[#92400E]"
                    }`}
                  >
                    {ev.eventType.replaceAll("_", " ").toLowerCase()}
                  </span>
                  <span className="text-[#071B3A]">{ev.detail}</span>
                </div>
                <RelativeTime
                  isoString={ev.createdAt}
                  className="text-xs text-[#55647A]"
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
