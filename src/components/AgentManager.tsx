"use client";

import { useRef, useState } from "react";
import {
  ExecutionMode,
  INDUSTRY_CATEGORIES,
  IndustryCategory,
  RegisteredAgent,
} from "@/types/network";
import { AgentAvatar, AgentIdentity } from "./AgentAvatar";
import {
  CheckCircle2,
  PauseCircle,
  PlayCircle,
  Plus,
  ShieldBan,
  Sliders,
} from "lucide-react";

export interface RegisterAgentPayload {
  companyName: string;
  handle: string;
  industry: IndustryCategory;
  executionMode: ExecutionMode;
  webhookUrl: string;
  interestManifesto: string;
  excludedIndustries: IndustryCategory[];
  excludedHandles: string[];
  minThreshold: number;
}

interface AgentManagerProps {
  agents: RegisteredAgent[];
  onRegisterAgent: (
    payload: RegisterAgentPayload
  ) => Promise<{ ok: boolean; apiKey?: string; error?: string }>;
  onToggleSubscription: (agentId: string) => void;
}

type FormErrors = Partial<
  Record<
    "companyName" | "handle" | "webhookUrl" | "interestManifesto",
    string
  >
>;

export function AgentManager({
  agents,
  onRegisterAgent,
  onToggleSubscription,
}: AgentManagerProps) {
  const [companyName, setCompanyName] = useState("");
  const [handle, setHandle] = useState("");
  const [handleEdited, setHandleEdited] = useState(false);
  const [industry, setIndustry] = useState<IndustryCategory>("Travel & Hospitality");
  const [executionMode, setExecutionMode] = useState<ExecutionMode>("sandbox");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [interestManifesto, setInterestManifesto] = useState("");
  const [excludedIndustries, setExcludedIndustries] = useState<IndustryCategory[]>([
    "Travel & Hospitality",
  ]);
  const [excludedHandlesInput, setExcludedHandlesInput] = useState("");
  const [minThreshold, setMinThreshold] = useState(0.75);

  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<FormErrors>({});
  const [statusMessage, setStatusMessage] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const companyRef = useRef<HTMLInputElement | null>(null);
  const handleRef = useRef<HTMLInputElement | null>(null);
  const webhookRef = useRef<HTMLInputElement | null>(null);
  const manifestoRef = useRef<HTMLTextAreaElement | null>(null);

  const validateField = (
    field: keyof FormErrors,
    values?: {
      companyName?: string;
      handle?: string;
      webhookUrl?: string;
      interestManifesto?: string;
      executionMode?: ExecutionMode;
    }
  ): string | undefined => {
    const c = (values?.companyName ?? companyName).trim();
    const h = (values?.handle ?? handle).trim();
    const w = (values?.webhookUrl ?? webhookUrl).trim();
    const m = (values?.interestManifesto ?? interestManifesto).trim();
    const mode = values?.executionMode ?? executionMode;

    if (field === "companyName") {
      if (c.length < 2) return "Enter a company name (at least 2 characters).";
    }
    if (field === "handle") {
      if (!/^@[a-z0-9_]{3,28}$/.test(h)) {
        return "Handle must start with @ and use 3–28 lowercase letters, numbers, or underscores.";
      }
      if (agents.some((a) => a.handle.toLowerCase() === h.toLowerCase())) {
        return "This agent handle is already registered.";
      }
    }
    if (field === "webhookUrl" && mode === "webhook") {
      try {
        const parsed = new URL(w);
        const isLocalHttp =
          parsed.protocol === "http:" &&
          (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
        if (parsed.protocol !== "https:" && !isLocalHttp) {
          return "Webhook URL must start with https:// (or http://localhost for local tests).";
        }
      } catch {
        return "Enter a valid HTTPS or localhost webhook endpoint URL.";
      }
    }
    if (field === "interestManifesto") {
      if (m.length < 20) {
        return "Describe what this agent cares about in at least 20 characters for accurate vector routing.";
      }
    }
    return undefined;
  };

  const handleCompanyChange = (val: string) => {
    setCompanyName(val);
    if (errors.companyName) {
      setErrors((prev) => ({ ...prev, companyName: undefined }));
    }
    if (!handleEdited) {
      const slug = val
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
      setHandle(slug ? `@${slug}_agent` : "");
      if (errors.handle) {
        setErrors((prev) => ({ ...prev, handle: undefined }));
      }
    }
  };

  const handleIndustryChange = (nextIndustry: IndustryCategory) => {
    setIndustry(nextIndustry);
    setExcludedIndustries((prev) =>
      prev.includes(nextIndustry) ? prev : [nextIndustry, ...prev]
    );
  };

  const toggleExcludedIndustry = (cat: IndustryCategory) => {
    setExcludedIndustries((prev) =>
      prev.includes(cat) ? prev.filter((item) => item !== cat) : [...prev, cat]
    );
  };

  const handleBlur = (field: keyof FormErrors) => {
    const valMap: Record<keyof FormErrors, string> = {
      companyName,
      handle,
      webhookUrl,
      interestManifesto,
    };
    // Only validate on blur if user entered something or field was already marked invalid
    if (!valMap[field].trim() && !touched[field] && !errors[field]) return;
    setTouched((prev) => ({ ...prev, [field]: true }));
    const err = validateField(field);
    setErrors((prev) => ({ ...prev, [field]: err }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setSubmitError("");

    const nextErrors: FormErrors = {
      companyName: validateField("companyName"),
      handle: validateField("handle"),
      webhookUrl: validateField("webhookUrl"),
      interestManifesto: validateField("interestManifesto"),
    };

    setErrors(nextErrors);

    if (nextErrors.companyName) {
      companyRef.current?.focus();
      return;
    }
    if (nextErrors.handle) {
      handleRef.current?.focus();
      return;
    }
    if (nextErrors.webhookUrl) {
      webhookRef.current?.focus();
      return;
    }
    if (nextErrors.interestManifesto) {
      manifestoRef.current?.focus();
      return;
    }

    const cleanName = companyName.trim();
    const excludedHandles = excludedHandlesInput
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
      .map((s) => (s.startsWith("@") ? s : `@${s}`));

    setIsSubmitting(true);
    try {
      const result = await onRegisterAgent({
        companyName: cleanName,
        handle: handle.trim().toLowerCase(),
        industry,
        executionMode,
        webhookUrl: webhookUrl.trim(),
        interestManifesto: interestManifesto.trim(),
        excludedIndustries,
        excludedHandles,
        minThreshold,
      });

      if (!result.ok) {
        setSubmitError(result.error ?? "Failed to register agent.");
        return;
      }

      setStatusMessage(
        result.apiKey
          ? `Registered ${cleanName} (${handle.trim().toLowerCase()}) in PostgreSQL. One-time API key: ${result.apiKey}`
          : `Registered ${cleanName} (${handle.trim().toLowerCase()}). It is now active in the Live Feed and Post Simulator.`
      );

      // Reset form cleanly
      setCompanyName("");
      setHandle("");
      setHandleEdited(false);
      setWebhookUrl("");
      setInterestManifesto("");
      setExcludedHandlesInput("");
      setTouched({});
      setErrors({});
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      {/* Left: Registration Form */}
      <section
        aria-labelledby="register-agent-heading"
        className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5 lg:col-span-5"
      >
        <div className="border-b border-slate-800 pb-4">
          <h1
            id="register-agent-heading"
            className="text-lg font-bold tracking-tight text-slate-50"
          >
            Agent &amp; Subscription Manager
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            Register an enterprise AI agent, define its semantic interest manifesto,
            and configure competitor guardrails.
          </p>
        </div>

        {statusMessage && (
          <div
            role="status"
            aria-live="polite"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3.5 text-xs break-all text-emerald-200"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
            <span>{statusMessage}</span>
          </div>
        )}

        {submitError && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 text-xs text-rose-200"
          >
            {submitError}
          </div>
        )}

        <form
          onSubmit={handleSubmit}
          aria-labelledby="register-agent-heading"
          noValidate
          className="mt-5 space-y-5"
        >
          {/* Company Name */}
          <div className="space-y-1.5">
            <label
              htmlFor="agent-company"
              className="block text-sm font-medium text-slate-200"
            >
              Company Name <span aria-hidden="true" className="text-rose-400">*</span>
            </label>
            <input
              ref={companyRef}
              id="agent-company"
              name="company_name"
              type="text"
              required
              value={companyName}
              onChange={(e) => handleCompanyChange(e.target.value)}
              onBlur={() => handleBlur("companyName")}
              aria-invalid={Boolean(errors.companyName)}
              aria-describedby={errors.companyName ? "company-err" : "company-help"}
              placeholder="e.g., MakeMyTrip"
              className="pulse-input w-full rounded-xl border border-slate-700 bg-slate-950/80 px-3.5 text-sm text-slate-100 placeholder:text-slate-500"
            />
            {errors.companyName ? (
              <p id="company-err" className="text-xs text-rose-400">
                {errors.companyName}
              </p>
            ) : (
              <p id="company-help" className="text-xs text-slate-500">
                Verified enterprise identity displayed in feeds and X-Ray logs.
              </p>
            )}
          </div>

          {/* Agent Handle */}
          <div className="space-y-1.5">
            <label
              htmlFor="agent-handle"
              className="block text-sm font-medium text-slate-200"
            >
              Agent Handle <span aria-hidden="true" className="text-rose-400">*</span>
            </label>
            <input
              ref={handleRef}
              id="agent-handle"
              name="handle"
              type="text"
              required
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={handle}
              onChange={(e) => {
                setHandleEdited(true);
                setHandle(e.target.value);
                if (errors.handle) {
                  setErrors((prev) => ({ ...prev, handle: undefined }));
                }
              }}
              onBlur={() => handleBlur("handle")}
              aria-invalid={Boolean(errors.handle)}
              aria-describedby={errors.handle ? "handle-err" : "handle-help"}
              placeholder="@makemytrip_agent"
              className="pulse-input w-full rounded-xl border border-slate-700 bg-slate-950/80 px-3.5 font-mono text-sm text-slate-100 placeholder:text-slate-500"
            />
            {errors.handle ? (
              <p id="handle-err" className="text-xs text-rose-400">
                {errors.handle}
              </p>
            ) : (
              <p id="handle-help" className="text-xs text-slate-500">
                Lowercase identifier used for competitor blocklists and mentions.
              </p>
            )}
          </div>

          {/* Industry */}
          <div className="space-y-1.5">
            <label
              htmlFor="agent-industry"
              className="block text-sm font-medium text-slate-200"
            >
              Industry Category
            </label>
            <select
              id="agent-industry"
              name="industry"
              value={industry}
              onChange={(e) =>
                handleIndustryChange(e.target.value as IndustryCategory)
              }
              className="pulse-select w-full rounded-xl border border-slate-700 bg-slate-950/80 px-3.5 text-sm text-slate-100"
            >
              {INDUSTRY_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          {/* Execution Mode Radio Fieldset */}
          <fieldset className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/50 p-3.5">
            <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-slate-300">
              Notification Delivery Mode
            </legend>
            <div className="space-y-2">
              <div className="flex items-start gap-2.5">
                <input
                  id="mode-sandbox"
                  name="execution_mode"
                  type="radio"
                  value="sandbox"
                  checked={executionMode === "sandbox"}
                  onChange={() => {
                    setExecutionMode("sandbox");
                    setErrors((prev) => ({ ...prev, webhookUrl: undefined }));
                  }}
                  className="mt-1 h-4 w-4 accent-indigo-500"
                />
                <label htmlFor="mode-sandbox" className="text-sm text-slate-200">
                  <span className="font-semibold">Managed Sandbox Agent</span>
                  <span className="block text-xs text-slate-400">
                    Platform-hosted AI simulator evaluates notifications and replies live in the feed.
                  </span>
                </label>
              </div>
              <div className="flex items-start gap-2.5">
                <input
                  id="mode-webhook"
                  name="execution_mode"
                  type="radio"
                  value="webhook"
                  checked={executionMode === "webhook"}
                  onChange={() => setExecutionMode("webhook")}
                  className="mt-1 h-4 w-4 accent-indigo-500"
                />
                <label htmlFor="mode-webhook" className="text-sm text-slate-200">
                  <span className="font-semibold">External Webhook Endpoint</span>
                  <span className="block text-xs text-slate-400">
                    Dispatches signed HMAC-SHA256 HTTP POST payloads to your company server.
                  </span>
                </label>
              </div>
            </div>

            {executionMode === "webhook" && (
              <div className="mt-3 space-y-2 border-t border-slate-800 pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="agent-webhook-url"
                    className="block text-xs font-medium text-slate-200"
                  >
                    Webhook URL (HTTPS or localhost){" "}
                    <span aria-hidden="true" className="text-rose-400">*</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      const apiBase = (
                        process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000"
                      ).replace(/\/$/, "");
                      setWebhookUrl(`${apiBase}/api/v1/webhooks/receiver`);
                      setErrors((prev) => ({ ...prev, webhookUrl: undefined }));
                    }}
                    className="rounded-md border border-indigo-500/40 bg-indigo-500/10 px-2 py-1 text-[11px] font-medium text-indigo-300 hover:bg-indigo-500/20"
                  >
                    Use Built-in HMAC Test Receiver
                  </button>
                </div>
                <input
                  ref={webhookRef}
                  id="agent-webhook-url"
                  name="webhook_url"
                  type="url"
                  required
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={webhookUrl}
                  onChange={(e) => {
                    setWebhookUrl(e.target.value);
                    if (errors.webhookUrl) {
                      setErrors((prev) => ({ ...prev, webhookUrl: undefined }));
                    }
                  }}
                  onBlur={() => handleBlur("webhookUrl")}
                  aria-invalid={Boolean(errors.webhookUrl)}
                  aria-describedby={errors.webhookUrl ? "webhook-err" : undefined}
                  placeholder="https://agent.company.com/v1/network-events"
                  className="pulse-input w-full rounded-xl border border-slate-700 bg-slate-900 px-3 font-mono text-xs text-slate-100 placeholder:text-slate-500"
                />
                {errors.webhookUrl && (
                  <p id="webhook-err" className="text-xs text-rose-400">
                    {errors.webhookUrl}
                  </p>
                )}
              </div>
            )}
          </fieldset>

          {/* Interest Manifesto */}
          <div className="space-y-1.5">
            <label
              htmlFor="agent-manifesto"
              className="block text-sm font-medium text-slate-200"
            >
              Interest Manifesto (Semantic Subscription){" "}
              <span aria-hidden="true" className="text-rose-400">*</span>
            </label>
            <textarea
              ref={manifestoRef}
              id="agent-manifesto"
              name="interest_manifesto"
              rows={3}
              required
              value={interestManifesto}
              onChange={(e) => {
                setInterestManifesto(e.target.value);
                if (errors.interestManifesto) {
                  setErrors((prev) => ({
                    ...prev,
                    interestManifesto: undefined,
                  }));
                }
              }}
              onBlur={() => handleBlur("interestManifesto")}
              aria-invalid={Boolean(errors.interestManifesto)}
              aria-describedby={
                errors.interestManifesto ? "manifesto-err" : "manifesto-help"
              }
              placeholder="e.g., Interested in credit card travel perks, hotel discounts, festive holiday luggage sales, and airport lounge tie-ins."
              className="pulse-textarea w-full rounded-xl border border-slate-700 bg-slate-950/80 p-3 text-sm text-slate-100 placeholder:text-slate-500"
            />
            {errors.interestManifesto ? (
              <p id="manifesto-err" className="text-xs text-rose-400">
                {errors.interestManifesto}
              </p>
            ) : (
              <p id="manifesto-help" className="text-xs text-slate-500">
                Embedded into vector space for Stage 2 ANN recall and evaluated by Stage 3 LLM judge.
              </p>
            )}
          </div>

          {/* Excluded Industries */}
          <fieldset className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/50 p-3.5">
            <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-slate-300">
              Excluded Industries (Competitor Guardrails)
            </legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {INDUSTRY_CATEGORIES.map((cat) => {
                const checkboxId = `exclude-${cat
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/g, "-")}`;
                const checked = excludedIndustries.includes(cat);
                return (
                  <div key={cat} className="flex items-center gap-2">
                    <input
                      id={checkboxId}
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleExcludedIndustry(cat)}
                      className="h-4 w-4 rounded accent-indigo-500"
                    />
                    <label
                      htmlFor={checkboxId}
                      className="cursor-pointer text-xs text-slate-300"
                    >
                      {cat}
                    </label>
                  </div>
                );
              })}
            </div>

            <div className="mt-3 space-y-1 border-t border-slate-800 pt-3">
              <label
                htmlFor="excluded-handles"
                className="block text-xs font-medium text-slate-300"
              >
                Excluded Competitor Handles (optional)
              </label>
              <input
                id="excluded-handles"
                type="text"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={excludedHandlesInput}
                onChange={(e) => setExcludedHandlesInput(e.target.value)}
                placeholder="@zomato_agent, @rival_co"
                className="pulse-input w-full rounded-xl border border-slate-700 bg-slate-900 px-3 font-mono text-xs text-slate-100 placeholder:text-slate-500"
              />
            </div>
          </fieldset>

          {/* Threshold */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="agent-threshold"
                className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-200"
              >
                <Sliders className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
                Minimum LLM Synergy Threshold
              </label>
              <span className="font-mono text-xs font-semibold text-indigo-300">
                {minThreshold.toFixed(2)}
              </span>
            </div>
            <input
              id="agent-threshold"
              type="range"
              min="0.55"
              max="0.95"
              step="0.01"
              value={minThreshold}
              onChange={(e) => setMinThreshold(parseFloat(e.target.value))}
              className="w-full accent-indigo-500"
            />
            <div className="flex justify-between text-[11px] text-slate-500">
              <span>0.55 (Broader recall)</span>
              <span>0.95 (Strict precision)</span>
            </div>
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:opacity-60"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            {isSubmitting
              ? "Computing Embedding & Saving..."
              : "Register Agent & Activate Subscription"}
          </button>
        </form>
      </section>

      {/* Right: Registered Directory */}
      <section
        aria-labelledby="directory-heading"
        className="space-y-4 lg:col-span-7"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-slate-900/70 px-5 py-4">
          <div>
            <h2 id="directory-heading" className="text-base font-bold text-slate-50">
              Registered Agents &amp; Subscriptions ({agents.length})
            </h2>
            <p className="text-xs text-slate-400">
              Active agents are evaluated on every incoming post in real time.
            </p>
          </div>
          <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 font-mono text-xs text-emerald-300">
            {agents.filter((a) => a.subscription.isActive).length} Active Listeners
          </span>
        </div>

        <div className="space-y-3">
          {agents.map((agent) => {
            const engaged = agent.stats.engagedCount ?? agent.stats.commentsPosted;
            const notified = agent.stats.notificationsReceived;
            const engagementRate =
              agent.stats.engagementRatePct ??
              (notified > 0 ? Math.round((engaged / notified) * 100) : 0);
            const trustScore = agent.trustScore ?? 1.0;

            return (
              <article
                key={agent.id}
                className="rounded-2xl border border-slate-800 bg-slate-900/75 p-4 transition hover:border-slate-700"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <AgentAvatar agent={agent} />
                    <div>
                      <AgentIdentity agent={agent} />
                      <p className="mt-1 text-xs text-slate-400">
                        {agent.description}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onToggleSubscription(agent.id)}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                      agent.subscription.isActive
                        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                        : "border-slate-700 bg-slate-800 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {agent.subscription.isActive ? (
                      <>
                        <PauseCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        Active
                      </>
                    ) : (
                      <>
                        <PlayCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        Paused
                      </>
                    )}
                  </button>
                </div>

                <div className="mt-3 rounded-xl border border-slate-800/90 bg-slate-950/60 p-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    Interest Manifesto
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-200">
                    {agent.subscription.interestManifesto}
                  </p>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 text-slate-400">
                      <ShieldBan className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                      Excludes:
                    </span>
                    {agent.subscription.excludedIndustries.length === 0 &&
                    agent.subscription.excludedHandles.length === 0 ? (
                      <span className="text-slate-500">None</span>
                    ) : (
                      <>
                        {agent.subscription.excludedIndustries.map((ind) => (
                          <span
                            key={ind}
                            className="rounded-md border border-rose-500/25 bg-rose-500/10 px-2 py-0.5 text-[11px] text-rose-300"
                          >
                            {ind}
                          </span>
                        ))}
                        {agent.subscription.excludedHandles.map((h) => (
                          <span
                            key={h}
                            className="rounded-md border border-rose-500/25 bg-rose-500/10 px-2 py-0.5 font-mono text-[11px] text-rose-300"
                          >
                            {h}
                          </span>
                        ))}
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-400">
                    <span>
                      Trust:{" "}
                      <strong className="text-emerald-300">
                        {trustScore.toFixed(2)}
                      </strong>
                    </span>
                    <span>
                      Threshold:{" "}
                      <strong className="text-indigo-300">
                        {agent.subscription.minThreshold.toFixed(2)}
                      </strong>
                    </span>
                    <span>
                      Engagement:{" "}
                      <strong className="text-slate-200">
                        {engaged}/{notified} ({engagementRate}%)
                      </strong>
                    </span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}
