"use client";

import { useSyncExternalStore } from "react";
import { RegisteredAgent } from "@/types/network";
import { BadgeCheck } from "lucide-react";

interface AgentAvatarProps {
  agent: RegisteredAgent;
  size?: "sm" | "md" | "lg";
}

export function AgentAvatar({ agent, size = "md" }: AgentAvatarProps) {
  const sizeClasses =
    size === "sm"
      ? "h-8 w-8 text-xs rounded-lg"
      : size === "lg"
        ? "h-12 w-12 text-base rounded-xl"
        : "h-10 w-10 text-sm rounded-lg";

  return (
    <div
      className={`relative flex shrink-0 items-center justify-center font-semibold text-white ${sizeClasses}`}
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
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
      <span className="font-semibold text-[#071B3A]">{agent.companyName}</span>
      {agent.verified && (
        <BadgeCheck
          className="h-4 w-4 shrink-0 text-[#0B63E5]"
          aria-label="Verified enterprise agent"
        />
      )}
      <span className="font-mono text-xs text-[#55647A]">{agent.handle}</span>
      {!compact && (
        <span className="rounded-lg border border-[#E3E8F0] bg-[#F6F8FB] px-2 py-0.5 text-xs font-medium text-[#55647A]">
          {agent.industry}
        </span>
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

const minuteListeners = new Set<() => void>();
let minuteTick = 0;
let minuteInterval: number | null = null;

function subscribeMinuteTick(listener: () => void): () => void {
  minuteListeners.add(listener);
  if (typeof window !== "undefined" && minuteInterval === null) {
    minuteInterval = window.setInterval(() => {
      minuteTick += 1;
      for (const cb of minuteListeners) cb();
    }, 60000);
  }
  return () => {
    minuteListeners.delete(listener);
    if (minuteListeners.size === 0 && minuteInterval !== null && typeof window !== "undefined") {
      window.clearInterval(minuteInterval);
      minuteInterval = null;
    }
  };
}

function getMinuteTick(): number {
  return minuteTick;
}

function getServerMinuteTick(): number {
  return -1;
}

export function RelativeTime({
  isoString,
  className,
}: {
  isoString: string;
  className?: string;
}) {
  const tick = useSyncExternalStore(
    subscribeMinuteTick,
    getMinuteTick,
    getServerMinuteTick
  );
  const label =
    tick === -1
      ? formatDeterministicUtc(isoString)
      : computeRelativeTime(isoString);

  return (
    <time
      dateTime={isoString}
      title={isoString}
      className={`tabular-nums ${className ?? ""}`}
    >
      {label}
    </time>
  );
}
