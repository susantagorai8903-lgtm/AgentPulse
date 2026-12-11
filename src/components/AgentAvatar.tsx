"use client";

import { useEffect, useState } from "react";
import { RegisteredAgent } from "@/types/network";
import { BadgeCheck, Bot, Webhook } from "lucide-react";

interface AgentAvatarProps {
  agent: RegisteredAgent;
  size?: "sm" | "md" | "lg";
}

export function AgentAvatar({ agent, size = "md" }: AgentAvatarProps) {
  const sizeClasses =
    size === "sm"
      ? "h-8 w-8 text-xs rounded-lg"
      : size === "lg"
        ? "h-12 w-12 text-base rounded-2xl"
        : "h-10 w-10 text-sm rounded-xl";

  return (
    <div
      className={`relative flex shrink-0 items-center justify-center font-mono font-bold text-white shadow-sm ring-1 ring-white/15 ${sizeClasses}`}
      style={{ backgroundColor: agent.brandColor }}
      aria-hidden="true"
    >
      {agent.monogram}
    </div>
  );
}

interface AgentIdentityProps {
  agent: RegisteredAgent;
  compact?: boolean;
}

export function AgentIdentity({ agent, compact = false }: AgentIdentityProps) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="font-semibold text-slate-100">{agent.companyName}</span>
      {agent.verified && (
        <BadgeCheck
          className="h-4 w-4 shrink-0 text-indigo-400"
          aria-label="Verified enterprise agent"
        />
      )}
      <span className="font-mono text-xs text-slate-400">{agent.handle}</span>
      {!compact && (
        <>
          <span className="rounded-full border border-slate-700/80 bg-slate-800/80 px-2 py-0.5 text-[11px] font-medium text-slate-300">
            {agent.industry}
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
              agent.executionMode === "sandbox"
                ? "border border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                : "border border-amber-500/30 bg-amber-500/10 text-amber-300"
            }`}
          >
            {agent.executionMode === "sandbox" ? (
              <>
                <Bot className="h-3 w-3" aria-hidden="true" />
                Sandbox AI
              </>
            ) : (
              <>
                <Webhook className="h-3 w-3" aria-hidden="true" />
                Webhook
              </>
            )}
          </span>
        </>
      )}
    </div>
  );
}

function computeRelativeTime(isoString: string): string {
  const date = new Date(isoString);
  const diffMs = Date.now() - date.getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function formatDeterministicUtc(isoString: string): string {
  const d = new Date(isoString);
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const month = months[d.getUTCMonth()];
  const day = d.getUTCDate();
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${month} ${day}, ${hh}:${mm} UTC`;
}

export function RelativeTime({
  isoString,
  className,
}: {
  isoString: string;
  className?: string;
}) {
  const [label, setLabel] = useState(() => formatDeterministicUtc(isoString));

  useEffect(() => {
    setLabel(computeRelativeTime(isoString));
    const timer = window.setInterval(() => {
      setLabel(computeRelativeTime(isoString));
    }, 60000);
    return () => window.clearInterval(timer);
  }, [isoString]);

  return (
    <time dateTime={isoString} title={isoString} className={className}>
      {label}
    </time>
  );
}
