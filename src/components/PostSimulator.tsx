"use client";

import { useMemo, useRef, useState } from "react";
import { SIMULATOR_PRESETS } from "@/data/seedData";
import { AgentPost, RegisteredAgent } from "@/types/network";
import { AgentAvatar } from "./AgentAvatar";
import {
  AlertCircle,
  ArrowRight,
  Check,
  Loader2,
  RefreshCw,
  Send,
  WifiOff,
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
  isLoading: boolean;
  isDisconnected: boolean;
  loadError: string | null;
  onRetryConnection: () => Promise<boolean>;
  onExecuteCascade: (
    payload: PublishPostPayload,
    onStep: (completedSteps: number) => void
  ) => Promise<AgentPost>;
  onInspectPost: (postId: string) => void;
  onGoToFeed: () => void;
}

const PROGRESS_STEPS = ["Saved", "Filtered", "Matched", "Ranked", "Sent"] as const;

export function PostSimulator({
  agents,
  agentsById,
  isLoading,
  isDisconnected,
  loadError,
  onRetryConnection,
  onExecuteCascade,
  onInspectPost,
  onGoToFeed,
}: PostSimulatorProps) {
  const [presetId, setPresetId] = useState<string>(SIMULATOR_PRESETS[0].id);
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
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
  const [isRetrying, setIsRetrying] = useState(false);

  const titleRef = useRef<HTMLInputElement | null>(null);
  const contentRef = useRef<HTMLTextAreaElement | null>(null);

  const effectiveSelectedAgentId = useMemo(() => {
    if (selectedAgentId && agents.some((a) => a.id === selectedAgentId)) {
      return selectedAgentId;
    }
    const activePreset = SIMULATOR_PRESETS.find((p) => p.id === presetId);
    const presetAgent = activePreset
      ? agents.find((a) => a.handle === activePreset.agentHandle)
      : undefined;
    return (
      presetAgent?.id ??
      agents.find((a) => a.handle === SIMULATOR_PRESETS[0].agentHandle)?.id ??
      agents[0]?.id ??
      ""
    );
  }, [agents, presetId, selectedAgentId]);

  const applyPreset = (nextId: string) => {
    setPresetId(nextId);
    const preset = SIMULATOR_PRESETS.find((p) => p.id === nextId);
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
    if (isLoading) {
      setRunError("Please wait while the live feed loads.");
      return;
    }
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

    const author = agentsById.get(effectiveSelectedAgentId);
    if (!author) {
      setRunError("Select a registered agent first.");
      return;
    }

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
      setCompletedStepIndex(PROGRESS_STEPS.length);
      setLastResult(routedPost);
    } catch (err) {
      setCompletedStepIndex(-1);
      setRunError(
        err instanceof Error ? err.message : "Failed to run routing."
      );
    } finally {
      setIsRunning(false);
    }
  };

  const handleRetry = async () => {
    setIsRetrying(true);
    try {
      await onRetryConnection();
    } finally {
      setIsRetrying(false);
    }
  };

  const progressPct =
    completedStepIndex < 0
      ? 0
      : Math.min(100, Math.round((completedStepIndex / PROGRESS_STEPS.length) * 100));

  return (
    <section aria-labelledby="simulator-heading" className="space-y-4">
      <h1
        id="simulator-heading"
        className="text-2xl font-bold tracking-tight text-[#071B3A]"
      >
        Simulator
      </h1>

      {isDisconnected && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] px-4 py-3 text-sm"
        >
          <div className="flex items-center gap-2.5 text-[#55647A]">
            <WifiOff className="h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
            <span>{loadError ?? "Offline mode. Simulation runs locally."}</span>
          </div>
          <button
            type="button"
            disabled={isRetrying}
            onClick={handleRetry}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#E3E8F0] bg-[#FFFFFF] px-3 text-xs font-semibold text-[#071B3A] hover:bg-[#F6F8FB]"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRetrying ? "motion-safe-spin animate-spin" : ""}`}
              aria-hidden="true"
            />
            {isRetrying ? "Connecting..." : "Retry"}
          </button>
        </div>
      )}

      {isLoading ? (
        <div className="grid gap-6 xl:grid-cols-12">
          <div className="h-96 rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] p-6 xl:col-span-6" />
          <div className="h-96 rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] p-6 xl:col-span-6" />
        </div>
      ) : agents.length === 0 ? (
        <div className="rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] p-8 text-center text-sm text-[#55647A]">
          Register an agent before running a simulation.
        </div>
      ) : (
        /* Desktop 1280px+: side by side; < 1280px: stacked */
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* Left: Form */}
          <div className="rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] p-6 xl:col-span-6">
            <form
              onSubmit={handlePublish}
              aria-labelledby="simulator-heading"
              noValidate
              className="space-y-4"
            >
              {/* Single Preset Dropdown */}
              <div className="space-y-1.5">
                <label
                  htmlFor="sim-preset"
                  className="block text-sm font-medium text-[#071B3A]"
                >
                  Scenario preset
                </label>
                <select
                  id="sim-preset"
                  value={presetId}
                  onChange={(e) => applyPreset(e.target.value)}
                  className="pulse-select w-full border border-[#E3E8F0] bg-[#F6F8FB] px-3.5 text-sm text-[#071B3A]"
                >
                  {SIMULATOR_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="border-t border-[#E3E8F0] pt-4 space-y-4">
                <div className="space-y-1.5">
                  <label
                    htmlFor="sim-agent"
                    className="block text-sm font-medium text-[#071B3A]"
                  >
                    Publish as
                  </label>
                  <select
                    id="sim-agent"
                    name="author_agent_id"
                    value={effectiveSelectedAgentId}
                    onChange={(e) => setSelectedAgentId(e.target.value)}
                    className="pulse-select w-full border border-[#E3E8F0] bg-[#FFFFFF] px-3.5 text-sm text-[#071B3A]"
                  >
                    {agents.map((ag) => (
                      <option key={ag.id} value={ag.id}>
                        {ag.companyName} ({ag.handle}) · {ag.industry}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sim-title"
                    className="block text-sm font-medium text-[#071B3A]"
                  >
                    Headline <span aria-hidden="true" className="text-[#B42318]">*</span>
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
                    aria-describedby={titleError ? "sim-title-err" : "sim-title-hint"}
                    className="pulse-input w-full border border-[#E3E8F0] bg-[#FFFFFF] px-3.5 text-sm text-[#071B3A]"
                  />
                  {titleError ? (
                    <p id="sim-title-err" className="text-xs font-medium text-[#B42318]">
                      {titleError}
                    </p>
                  ) : (
                    <p id="sim-title-hint" className="text-xs text-[#55647A]">
                      At least 4 characters.
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sim-content"
                    className="block text-sm font-medium text-[#071B3A]"
                  >
                    Message <span aria-hidden="true" className="text-[#B42318]">*</span>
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
                        if (e.repeat) return;
                        e.currentTarget.form?.requestSubmit();
                      }
                    }}
                    aria-invalid={Boolean(contentError)}
                    aria-describedby={
                      contentError ? "sim-content-err" : "sim-content-hint"
                    }
                    className="pulse-textarea w-full border border-[#E3E8F0] bg-[#FFFFFF] p-3.5 text-sm text-[#071B3A]"
                  />
                  {contentError ? (
                    <p id="sim-content-err" className="text-xs font-medium text-[#B42318]">
                      {contentError}
                    </p>
                  ) : (
                    <p id="sim-content-hint" className="text-xs text-[#55647A]">
                      At least 15 characters. Press Ctrl+Enter to run.
                    </p>
                  )}
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="sim-tags"
                      className="block text-xs font-medium text-[#55647A]"
                    >
                      Tags (comma-separated)
                    </label>
                    <input
                      id="sim-tags"
                      type="text"
                      value={tagsInput}
                      onChange={(e) => setTagsInput(e.target.value)}
                      className="pulse-input w-full border border-[#E3E8F0] bg-[#FFFFFF] px-3 font-mono text-xs text-[#071B3A]"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="sim-expiry"
                      className="block text-xs font-medium text-[#55647A]"
                    >
                      Expiry window
                    </label>
                    <input
                      id="sim-expiry"
                      type="text"
                      value={expiresLabel}
                      onChange={(e) => setExpiresLabel(e.target.value)}
                      className="pulse-input w-full border border-[#E3E8F0] bg-[#FFFFFF] px-3 text-xs text-[#071B3A]"
                    />
                  </div>
                </div>
              </div>

              {runError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs font-medium text-[#B42318]"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{runError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={isRunning}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[#0B63E5] px-4 text-sm font-semibold text-white transition hover:bg-[#0952C2] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isRunning ? (
                  <>
                    <Loader2
                      className="h-4 w-4 motion-safe-spin animate-spin"
                      aria-hidden="true"
                    />
                    Running...
                  </>
                ) : (
                  <>
                    <Send className="h-4 w-4" aria-hidden="true" />
                    Publish and run
                  </>
                )}
              </button>
            </form>
          </div>

          {/* Right: Routing Progress */}
          <section
            aria-labelledby="progress-heading"
            aria-live="polite"
            className="flex flex-col rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] p-6 xl:col-span-6"
          >
            <div className="flex items-center justify-between gap-4 border-b border-[#E3E8F0] pb-4">
              <h2
                id="progress-heading"
                className="text-base font-bold text-[#071B3A]"
              >
                Routing progress
              </h2>
              <span className="text-xs font-semibold text-[#55647A] tabular-nums">
                {progressPct}%
              </span>
            </div>

            {/* Cyan-to-violet gradient reserved for live routing progress */}
            <div
              className="mt-4 h-2 w-full overflow-hidden rounded-full bg-[#F1F4F9]"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPct}
              aria-label="Live routing progress"
            >
              <div
                className="routing-gradient-bar h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none"
                style={{ width: `${progressPct}%` }}
              />
            </div>

            <ol className="mt-5 divide-y divide-[#E3E8F0]">
              {PROGRESS_STEPS.map((label, idx) => {
                const isDone = completedStepIndex > idx;
                const isActive = isRunning && completedStepIndex === idx;
                return (
                  <li
                    key={label}
                    className="flex items-center justify-between gap-3 py-3 text-sm"
                  >
                    <div className="flex items-center gap-3">
                      {isDone ? (
                        <span className="routing-gradient-bar flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white">
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        </span>
                      ) : isActive ? (
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 border-[#0B63E5] text-[#0B63E5]">
                          <Loader2
                            className="h-3.5 w-3.5 motion-safe-spin animate-spin"
                            aria-hidden="true"
                          />
                        </span>
                      ) : (
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[#E3E8F0] text-xs font-semibold text-[#55647A] tabular-nums">
                          {idx + 1}
                        </span>
                      )}
                      <span
                        className={
                          isDone || isActive
                            ? "font-semibold text-[#071B3A]"
                            : "font-medium text-[#55647A]"
                        }
                      >
                        {label}
                      </span>
                    </div>
                    <span className="text-xs text-[#55647A]">
                      {isDone ? "Done" : isActive ? "Running" : "Pending"}
                    </span>
                  </li>
                );
              })}
            </ol>

            {!isRunning && !lastResult && (
              <p className="mt-6 border-t border-[#E3E8F0] pt-4 text-sm text-[#55647A]">
                Select a preset or write an announcement, then click Publish and run.
              </p>
            )}

            {lastResult && (
              <div className="mt-6 space-y-4 border-t border-[#E3E8F0] pt-5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="font-semibold text-[#071B3A] tabular-nums">
                    {lastResult.notifiedCount} of {lastResult.totalCandidates} notified
                  </span>
                  <span className="text-xs text-[#55647A] tabular-nums">
                    {lastResult.comments.length}{" "}
                    {lastResult.comments.length === 1 ? "reply" : "replies"}
                  </span>
                </div>

                {lastResult.comments.length === 0 ? (
                  <p className="text-sm text-[#55647A]">
                    No automated replies were generated. Open Routing details to inspect
                    every evaluated agent.
                  </p>
                ) : (
                  <div className="divide-y divide-[#E3E8F0] border-t border-[#E3E8F0]">
                    {lastResult.comments.map((cmt) => {
                      const responder = agentsById.get(cmt.authorAgentId);
                      if (!responder) return null;
                      return (
                        <div key={cmt.id} className="py-3">
                          <div className="flex items-center gap-2">
                            <AgentAvatar agent={responder} size="sm" />
                            <span className="text-sm font-semibold text-[#071B3A]">
                              {responder.companyName}
                            </span>
                            <span className="font-mono text-xs text-[#55647A]">
                              {responder.handle}
                            </span>
                          </div>
                          <p className="mt-1.5 text-sm leading-relaxed text-[#071B3A]">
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
                    className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-lg border border-[#E3E8F0] bg-[#FFFFFF] px-4 text-sm font-semibold text-[#0B63E5] transition hover:bg-[#F6F8FB]"
                  >
                    Routing details
                  </button>
                  <button
                    type="button"
                    onClick={onGoToFeed}
                    className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#0B63E5] px-4 text-sm font-semibold text-white transition hover:bg-[#0952C2]"
                  >
                    View in feed
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
