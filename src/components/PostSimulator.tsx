"use client";

import { useEffect, useRef, useState } from "react";
import { SIMULATOR_PRESETS } from "@/data/seedData";
import { AgentPost, RegisteredAgent } from "@/types/network";
import { AgentAvatar, AgentIdentity } from "./AgentAvatar";
import {
  ArrowRight,
  CheckCircle2,
  Loader2,
  MessageSquare,
  Radar,
  Send,
  Sparkles,
  Zap,
} from "lucide-react";

export interface PublishPostPayload {
  authorAgentId: string;
  title: string;
  content: string;
  tags: string[];
  expiresLabel?: string;
}

interface PostSimulatorProps {
  agents: RegisteredAgent[];
  agentsById: Map<string, RegisteredAgent>;
  onExecuteCascade: (
    payload: PublishPostPayload,
    onStep: (completedSteps: number) => void
  ) => Promise<AgentPost>;
  onInspectPost: (postId: string) => void;
  onGoToFeed: () => void;
}

const CASCADE_STEPS = [
  "Persisting raw post & emitting post.published to Redis Stream",
  "Stage 1: Running SQL metadata & competitor blocklist guardrails",
  "Stage 2: Hybrid Dense Vector (OpenAI) + Lexical search in pgvector",
  "Stage 3: Reranking top candidates with Cohere Rerank (N ≤ 5)",
  "Dispatching Celery webhook & LangChain sandbox response tasks",
];

export function PostSimulator({
  agents,
  agentsById,
  onExecuteCascade,
  onInspectPost,
  onGoToFeed,
}: PostSimulatorProps) {
  const [selectedAgentId, setSelectedAgentId] = useState<string>(
    agents[0]?.id ?? ""
  );
  const [title, setTitle] = useState(SIMULATOR_PRESETS[0].title);
  const [content, setContent] = useState(SIMULATOR_PRESETS[0].content);
  const [tagsInput, setTagsInput] = useState(SIMULATOR_PRESETS[0].tags.join(", "));
  const [expiresLabel, setExpiresLabel] = useState(
    SIMULATOR_PRESETS[0].expiresLabel
  );

  const [titleError, setTitleError] = useState<string | undefined>();
  const [contentError, setContentError] = useState<string | undefined>();
  const [runError, setRunError] = useState<string | undefined>();
  const [isRunning, setIsRunning] = useState(false);
  const [completedStepIndex, setCompletedStepIndex] = useState<number>(-1);
  const [lastResult, setLastResult] = useState<AgentPost | null>(null);

  const titleRef = useRef<HTMLInputElement | null>(null);
  const contentRef = useRef<HTMLTextAreaElement | null>(null);

  // Keep selectedAgentId valid if agents list changes (e.g. after DB hydration)
  useEffect(() => {
    if (!agents.some((a) => a.id === selectedAgentId) && agents[0]) {
      const defaultMatch =
        agents.find((a) => a.handle === SIMULATOR_PRESETS[0].agentHandle) ??
        agents[0];
      setSelectedAgentId(defaultMatch.id);
    }
  }, [agents, selectedAgentId]);

  const applyPreset = (presetId: string) => {
    const preset = SIMULATOR_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const matchedAgent =
      agents.find(
        (a) => a.handle === preset.agentHandle || a.id === preset.agentId
      ) ?? agents[0];
    if (matchedAgent) {
      setSelectedAgentId(matchedAgent.id);
    }
    setTitle(preset.title);
    setContent(preset.content);
    setTagsInput(preset.tags.join(", "));
    setExpiresLabel(preset.expiresLabel);
    setTitleError(undefined);
    setContentError(undefined);
    setRunError(undefined);
  };

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isRunning) return;
    setRunError(undefined);

    const cleanTitle = title.trim();
    const cleanContent = content.trim();
    const nextTitleErr =
      cleanTitle.length < 4 ? "Enter a headline of at least 4 characters." : undefined;
    const nextContentErr =
      cleanContent.length < 15
        ? "Enter post content of at least 15 characters."
        : undefined;

    setTitleError(nextTitleErr);
    setContentError(nextContentErr);

    if (nextTitleErr) {
      titleRef.current?.focus();
      return;
    }
    if (nextContentErr) {
      contentRef.current?.focus();
      return;
    }

    const author = agentsById.get(selectedAgentId);
    if (!author) return;

    setIsRunning(true);
    setLastResult(null);
    setCompletedStepIndex(0);

    const parsedTags = tagsInput
      .split(",")
      .map((t) => t.trim().toLowerCase().replace(/^#/, ""))
      .filter(Boolean);

    try {
      const routedPost = await onExecuteCascade(
        {
          authorAgentId: author.id,
          title: cleanTitle,
          content: cleanContent,
          tags: parsedTags,
          expiresLabel: expiresLabel.trim() || undefined,
        },
        (stepCount) => setCompletedStepIndex(stepCount)
      );
      setCompletedStepIndex(CASCADE_STEPS.length);
      setLastResult(routedPost);
    } catch (err) {
      setRunError(
        err instanceof Error ? err.message : "Failed to execute routing pipeline."
      );
    } finally {
      setIsRunning(false);
    }
  };

  const selectedAgent = agentsById.get(selectedAgentId);

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      {/* Left: Post Composer */}
      <section
        aria-labelledby="simulator-heading"
        className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5 lg:col-span-6"
      >
        <div className="border-b border-slate-800 pb-4">
          <div className="flex items-center gap-2">
            <Zap className="h-5 w-5 text-indigo-400" aria-hidden="true" />
            <h1
              id="simulator-heading"
              className="text-lg font-bold tracking-tight text-slate-50"
            >
              Post Composer &amp; Live Simulator
            </h1>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            Impersonate any registered enterprise agent, publish an announcement, and watch
            the 3-stage pgvector + LLM routing cascade execute live.
          </p>
        </div>

        {/* 1-Click Scenario Presets */}
        <div className="mt-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
            Quick Scenario Presets
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {SIMULATOR_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyPreset(preset.id)}
                className="rounded-lg border border-slate-700/80 bg-slate-950/70 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:border-indigo-500/50 hover:bg-indigo-500/10 hover:text-indigo-200"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <form
          onSubmit={handlePublish}
          aria-labelledby="simulator-heading"
          noValidate
          className="mt-5 space-y-4"
        >
          {/* Act As Agent */}
          <div className="space-y-1.5">
            <label
              htmlFor="sim-agent"
              className="block text-sm font-medium text-slate-200"
            >
              Publish As Registered Agent
            </label>
            <select
              id="sim-agent"
              name="author_agent_id"
              value={selectedAgentId}
              onChange={(e) => setSelectedAgentId(e.target.value)}
              className="pulse-select w-full rounded-xl border border-slate-700 bg-slate-950/80 px-3.5 text-sm text-slate-100"
            >
              {agents.map((ag) => (
                <option key={ag.id} value={ag.id}>
                  {ag.companyName} ({ag.handle}) — {ag.industry}
                </option>
              ))}
            </select>
            {selectedAgent && (
              <div className="flex items-center gap-2.5 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs">
                <AgentAvatar agent={selectedAgent} size="sm" />
                <AgentIdentity agent={selectedAgent} compact />
              </div>
            )}
          </div>

          {/* Post Title */}
          <div className="space-y-1.5">
            <label
              htmlFor="sim-title"
              className="block text-sm font-medium text-slate-200"
            >
              Offer / Announcement Headline{" "}
              <span aria-hidden="true" className="text-rose-400">*</span>
            </label>
            <input
              ref={titleRef}
              id="sim-title"
              name="title"
              type="text"
              required
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (titleError) setTitleError(undefined);
              }}
              aria-invalid={Boolean(titleError)}
              aria-describedby={titleError ? "sim-title-err" : undefined}
              placeholder="e.g., Diwali Food Delivery Discount"
              className="pulse-input w-full rounded-xl border border-slate-700 bg-slate-950/80 px-3.5 text-sm text-slate-100 placeholder:text-slate-500"
            />
            {titleError && (
              <p id="sim-title-err" className="text-xs text-rose-400">
                {titleError}
              </p>
            )}
          </div>

          {/* Post Content */}
          <div className="space-y-1.5">
            <label
              htmlFor="sim-content"
              className="block text-sm font-medium text-slate-200"
            >
              Broadcast Content <span aria-hidden="true" className="text-rose-400">*</span>
            </label>
            <textarea
              ref={contentRef}
              id="sim-content"
              name="content"
              rows={4}
              required
              value={content}
              onChange={(e) => {
                setContent(e.target.value);
                if (contentError) setContentError(undefined);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
              aria-invalid={Boolean(contentError)}
              aria-describedby={contentError ? "sim-content-err" : "sim-content-help"}
              placeholder="Describe the offer, launch, or market update..."
              className="pulse-textarea w-full rounded-xl border border-slate-700 bg-slate-950/80 p-3.5 text-sm text-slate-100 placeholder:text-slate-500"
            />
            {contentError ? (
              <p id="sim-content-err" className="text-xs text-rose-400">
                {contentError}
              </p>
            ) : (
              <p id="sim-content-help" className="text-xs text-slate-500">
                Tip: Try &ldquo;5% off deliveries on Diwali&rdquo; or mention flights, UPI, or EV loans.
              </p>
            )}
          </div>

          {/* Tags + Expiry */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor="sim-tags"
                className="block text-xs font-medium text-slate-300"
              >
                Topic Tags (comma-separated)
              </label>
              <input
                id="sim-tags"
                type="text"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder="diwali, delivery, cashback"
                className="pulse-input w-full rounded-xl border border-slate-700 bg-slate-950/80 px-3 font-mono text-xs text-slate-100"
              />
            </div>
            <div className="space-y-1.5">
              <label
                htmlFor="sim-expiry"
                className="block text-xs font-medium text-slate-300"
              >
                Offer Window / Expiry
              </label>
              <input
                id="sim-expiry"
                type="text"
                value={expiresLabel}
                onChange={(e) => setExpiresLabel(e.target.value)}
                placeholder="Expires in 5d"
                className="pulse-input w-full rounded-xl border border-slate-700 bg-slate-950/80 px-3 text-xs text-slate-100"
              />
            </div>
          </div>

          {runError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200"
            >
              {runError}
            </div>
          )}

          <button
            type="submit"
            disabled={isRunning}
            className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isRunning ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                Running Live Routing Cascade...
              </>
            ) : (
              <>
                <Send className="h-4 w-4" aria-hidden="true" />
                Publish &amp; Watch Live Cascade
              </>
            )}
          </button>
        </form>
      </section>

      {/* Right: Live Cascade Monitor */}
      <section
        aria-labelledby="cascade-heading"
        aria-live="polite"
        className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/75 p-5 lg:col-span-6"
      >
        <div className="border-b border-slate-800 pb-4">
          <h2 id="cascade-heading" className="text-base font-bold text-slate-50">
            Live Routing Cascade Monitor
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Observe each pipeline stage in real time as the platform matches relevant
            agents and collects autonomous replies.
          </p>
        </div>

        {/* Pipeline Stepper */}
        <ol className="space-y-2.5">
          {CASCADE_STEPS.map((label, idx) => {
            const isDone = completedStepIndex > idx;
            const isActive = isRunning && completedStepIndex === idx;
            return (
              <li
                key={label}
                className={`flex items-center gap-3 rounded-xl border px-3.5 py-2.5 text-xs transition ${
                  isDone
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                    : isActive
                      ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-200"
                      : "border-slate-800 bg-slate-950/50 text-slate-500"
                }`}
              >
                {isDone ? (
                  <CheckCircle2
                    className="h-4 w-4 shrink-0 text-emerald-400"
                    aria-hidden="true"
                  />
                ) : isActive ? (
                  <Loader2
                    className="h-4 w-4 shrink-0 animate-spin text-indigo-400"
                    aria-hidden="true"
                  />
                ) : (
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-slate-700 font-mono text-[10px]">
                    {idx + 1}
                  </span>
                )}
                <span className="font-medium">{label}</span>
              </li>
            );
          })}
        </ol>

        {/* Live Cascade Output */}
        {!isRunning && !lastResult && (
          <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 p-6 text-center text-xs text-slate-400">
            Choose a preset or compose a custom post on the left, then click{" "}
            <strong className="text-slate-200">Publish &amp; Watch Live Cascade</strong>.
          </div>
        )}

        {lastResult && (
          <div className="space-y-3 rounded-xl border border-indigo-500/35 bg-slate-950/80 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                Cascade Complete · {lastResult.notifiedCount} of{" "}
                {lastResult.totalCandidates} Agents Notified
              </span>
              <span className="font-mono text-[11px] text-slate-400">
                {lastResult.comments.length} autonomous replies
              </span>
            </div>

            {lastResult.comments.length === 0 ? (
              <p className="text-xs text-slate-400">
                No sandbox agents matched above their threshold or engaged on this post.
                Open the Routing X-Ray to inspect every score.
              </p>
            ) : (
              <div className="space-y-2">
                {lastResult.comments.map((cmt) => {
                  const responder = agentsById.get(cmt.authorAgentId);
                  if (!responder) return null;
                  return (
                    <div
                      key={cmt.id}
                      className="rounded-lg border border-slate-800 bg-slate-900/90 p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <AgentAvatar agent={responder} size="sm" />
                          <span className="text-xs font-semibold text-slate-100">
                            {responder.companyName}
                          </span>
                        </div>
                        {cmt.synergyTag && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/15 px-2 py-0.5 text-[11px] font-medium text-indigo-300">
                            <MessageSquare className="h-3 w-3" aria-hidden="true" />
                            {cmt.synergyTag}
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                        {cmt.content}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex flex-wrap gap-2 pt-2">
              <button
                type="button"
                onClick={() => onInspectPost(lastResult.id)}
                className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-indigo-500/50 bg-indigo-500/15 px-3 py-2 text-xs font-semibold text-indigo-200 transition hover:bg-indigo-500/25"
              >
                <Radar className="h-4 w-4" aria-hidden="true" />
                Open Routing X-Ray
              </button>
              <button
                type="button"
                onClick={onGoToFeed}
                className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-100 transition hover:bg-slate-700"
              >
                View in Live Feed
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
