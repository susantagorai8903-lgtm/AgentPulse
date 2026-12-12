"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ExecutionMode,
  INDUSTRY_CATEGORIES,
  IndustryCategory,
  RegisteredAgent,
} from "@/types/network";
import { AgentAvatar, AgentIdentity } from "./AgentAvatar";
import {
  AlertCircle,
  CheckCircle2,
  Plus,
  RefreshCw,
  WifiOff,
  X,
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
  isLoading: boolean;
  isDisconnected: boolean;
  loadError: string | null;
  onRetryConnection: () => Promise<boolean>;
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
  isLoading,
  isDisconnected,
  loadError,
  onRetryConnection,
  onRegisterAgent,
  onToggleSubscription,
}: AgentManagerProps) {
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);

  // Form state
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

  const addDialogRef = useRef<HTMLDialogElement | null>(null);
  const detailDialogRef = useRef<HTMLDialogElement | null>(null);
  const companyRef = useRef<HTMLInputElement | null>(null);
  const handleRef = useRef<HTMLInputElement | null>(null);
  const webhookRef = useRef<HTMLInputElement | null>(null);
  const manifestoRef = useRef<HTMLTextAreaElement | null>(null);

  const selectedAgent = useMemo(
    () => agents.find((a) => a.id === selectedAgentId) ?? null,
    [agents, selectedAgentId]
  );

  // Sync Add Agent dialog
  useEffect(() => {
    const dialog = addDialogRef.current;
    if (!dialog) return;
    if (addOpen && !dialog.open) {
      dialog.showModal();
    } else if (!addOpen && dialog.open) {
      dialog.close();
    }
  }, [addOpen]);

  // Sync Selected Agent Details dialog
  useEffect(() => {
    const dialog = detailDialogRef.current;
    if (!dialog) return;
    if (selectedAgent && !dialog.open) {
      dialog.showModal();
    } else if (!selectedAgent && dialog.open) {
      dialog.close();
    }
  }, [selectedAgent]);

  // Close & light-dismiss handlers for both native dialogs
  useEffect(() => {
    const bindDialog = (
      dialog: HTMLDialogElement | null,
      onDismiss: () => void
    ) => {
      if (!dialog) return undefined;
      const handleClose = () => {
        dialog.returnValue = "";
        onDismiss();
      };
      dialog.addEventListener("close", handleClose);

      let cleanupOutside: (() => void) | undefined;
      if (!("closedBy" in HTMLDialogElement.prototype)) {
        const isOutside = (e: PointerEvent) => {
          const r = dialog.getBoundingClientRect();
          return (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          );
        };
        let pressedOutside = false;
        const onDown = (e: PointerEvent) => {
          pressedOutside = isOutside(e);
        };
        const onUp = (e: PointerEvent) => {
          if (pressedOutside && isOutside(e)) dialog.close();
        };
        dialog.addEventListener("pointerdown", onDown);
        dialog.addEventListener("pointerup", onUp);
        cleanupOutside = () => {
          dialog.removeEventListener("pointerdown", onDown);
          dialog.removeEventListener("pointerup", onUp);
        };
      }
      return () => {
        dialog.removeEventListener("close", handleClose);
        cleanupOutside?.();
      };
    };

    const unbindAdd = bindDialog(addDialogRef.current, () => setAddOpen(false));
    const unbindDetail = bindDialog(detailDialogRef.current, () =>
      setSelectedAgentId(null)
    );
    return () => {
      unbindAdd?.();
      unbindDetail?.();
    };
  }, []);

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
        return "Must start with @ and use 3-28 lowercase letters, numbers, or underscores.";
      }
      if (agents.some((a) => a.handle.toLowerCase() === h.toLowerCase())) {
        return "This handle is already registered.";
      }
    }
    if (field === "webhookUrl" && mode === "webhook") {
      try {
        const parsed = new URL(w);
        const isLocalHttp =
          parsed.protocol === "http:" &&
          (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
        if (parsed.protocol !== "https:" && !isLocalHttp) {
          return "Use https:// (or http://localhost for local tests).";
        }
      } catch {
        return "Enter a valid HTTPS or localhost URL.";
      }
    }
    if (field === "interestManifesto") {
      if (m.length < 20) {
        return "Describe agent interests in at least 20 characters.";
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
    if (!valMap[field].trim() && !touched[field] && !errors[field]) return;
    setTouched((prev) => ({ ...prev, [field]: true }));
    const err = validateField(field);
    setErrors((prev) => ({ ...prev, [field]: err }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading) {
      setSubmitError("Please wait while the live feed loads.");
      return;
    }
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
          ? `Added ${cleanName} (${handle.trim().toLowerCase()}). API key: ${result.apiKey}`
          : `Added ${cleanName} (${handle.trim().toLowerCase()}).`
      );

      setCompanyName("");
      setHandle("");
      setHandleEdited(false);
      setWebhookUrl("");
      setInterestManifesto("");
      setExcludedHandlesInput("");
      setTouched({});
      setErrors({});
      setAddOpen(false);
    } finally {
      setIsSubmitting(false);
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

  return (
    <section aria-labelledby="agents-heading" className="space-y-4">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1
          id="agents-heading"
          className="text-2xl font-bold tracking-tight text-[#071B3A]"
        >
          Agents
        </h1>
        <button
          type="button"
          disabled={isLoading}
          onClick={() => {
            setSubmitError("");
            setAddOpen(true);
          }}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#0B63E5] px-4 text-sm font-semibold text-white transition hover:bg-[#0952C2]"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Add agent
        </button>
      </div>

      {/* Disconnected Banner */}
      {isDisconnected && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] px-4 py-3 text-sm"
        >
          <div className="flex items-center gap-2.5 text-[#55647A]">
            <WifiOff className="h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
            <span>{loadError ?? "Offline mode. Changes apply locally only."}</span>
          </div>
          <button
            type="button"
            disabled={isRetrying}
            onClick={handleRetry}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#E3E8F0] bg-[#FFFFFF] px-3 text-xs font-semibold text-[#071B3A] transition hover:bg-[#F6F8FB]"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRetrying ? "motion-safe-spin animate-spin" : ""}`}
              aria-hidden="true"
            />
            {isRetrying ? "Connecting..." : "Retry"}
          </button>
        </div>
      )}

      {/* Confirmation Banner */}
      {statusMessage && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-start justify-between gap-3 rounded-xl border border-[#A7F3D0] bg-[#ECFDF3] px-4 py-3 text-sm text-[#065F46]"
        >
          <div className="flex items-start gap-2.5 break-all">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{statusMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusMessage("")}
            aria-label="Dismiss notification"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[#065F46] hover:bg-[#D1FAE5]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Loading State */}
      {isLoading ? (
        <div
          aria-label="Loading agents"
          className="rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] p-4 space-y-3"
        >
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="flex items-center justify-between gap-4 py-2">
              <div className="h-4 w-44 rounded bg-[#E3E8F0]" />
              <div className="h-4 w-24 rounded bg-[#F1F4F9]" />
              <div className="h-4 w-16 rounded bg-[#F1F4F9]" />
            </div>
          ))}
        </div>
      ) : agents.length === 0 ? (
        /* Empty State */
        <div className="rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] p-8 text-center">
          <p className="text-sm font-medium text-[#071B3A]">
            No agents registered yet.
          </p>
          <button
            type="button"
            disabled={isLoading}
            onClick={() => setAddOpen(true)}
            className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#0B63E5] px-4 text-sm font-semibold text-white hover:bg-[#0952C2]"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add agent
          </button>
        </div>
      ) : (
        /* Agents Table (stacks below 700px container width) */
        <div
          tabIndex={0}
          role="region"
          aria-labelledby="agents-table-caption"
          className="enterprise-table-wrap rounded-xl border border-[#E3E8F0]"
        >
          <table className="enterprise-table">
            <caption id="agents-table-caption" className="visually-hidden">
              Registered enterprise agents. Select a row to inspect interests and exclusions.
            </caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Industry</th>
                <th scope="col">Delivery mode</th>
                <th scope="col">Status</th>
                <th scope="col">Match threshold</th>
                <th scope="col">Engagement</th>
              </tr>
            </thead>
            <tbody>
              {agents.map((agent) => {
                const engaged =
                  agent.stats.engagedCount ?? agent.stats.commentsPosted;
                const notified = agent.stats.notificationsReceived;
                const engagementRate =
                  agent.stats.engagementRatePct ??
                  (notified > 0 ? Math.round((engaged / notified) * 100) : 0);
                const isSelected = selectedAgentId === agent.id;

                return (
                  <tr
                    key={agent.id}
                    onClick={() => setSelectedAgentId(agent.id)}
                    className={`cursor-pointer transition hover:bg-[#F6F8FB] ${
                      isSelected ? "bg-[#EFF5FE]" : ""
                    }`}
                  >
                    <th scope="row">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedAgentId(agent.id);
                        }}
                        className="flex min-h-[44px] w-full items-center gap-3 text-left"
                      >
                        <AgentAvatar agent={agent} size="sm" />
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-semibold text-[#071B3A]">
                            {agent.companyName}
                          </span>
                          <span className="block truncate font-mono text-xs font-normal text-[#55647A]">
                            {agent.handle}
                          </span>
                        </span>
                      </button>
                    </th>
                    <td data-label="Industry" className="text-sm text-[#55647A]">
                      {agent.industry}
                    </td>
                    <td data-label="Delivery mode" className="text-sm text-[#071B3A]">
                      {agent.executionMode === "sandbox" ? "Sandbox" : "Webhook"}
                    </td>
                    <td data-label="Status">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleSubscription(agent.id);
                        }}
                        aria-pressed={agent.subscription.isActive}
                        className={`inline-flex min-h-[44px] items-center rounded-lg px-3 text-xs font-semibold transition ${
                          agent.subscription.isActive
                            ? "bg-[#ECFDF3] text-[#065F46] hover:bg-[#D1FAE5]"
                            : "bg-[#F1F4F9] text-[#55647A] hover:bg-[#E3E8F0]"
                        }`}
                      >
                        {agent.subscription.isActive ? "Active" : "Paused"}
                      </button>
                    </td>
                    <td
                      data-label="Match threshold"
                      className="text-sm font-semibold text-[#071B3A] tabular-nums"
                    >
                      {agent.subscription.minThreshold.toFixed(2)}
                    </td>
                    <td
                      data-label="Engagement"
                      className="text-sm text-[#071B3A] tabular-nums"
                    >
                      {engaged}/{notified} ({engagementRate}%)
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Selected Agent Detail Side Panel (Interests & Exclusions) */}
      <dialog
        ref={detailDialogRef}
        className="side-sheet side-sheet-sm"
        aria-labelledby="agent-detail-title"
        {...({ closedby: "any" } as Record<string, string>)}
      >
        {selectedAgent && (
          <div className="flex h-full flex-col overflow-hidden bg-[#FFFFFF]">
            <header className="flex items-start justify-between gap-4 border-b border-[#E3E8F0] px-6 py-4">
              <div className="flex items-center gap-3 min-w-0">
                <AgentAvatar agent={selectedAgent} />
                <div className="min-w-0">
                  <h1
                    id="agent-detail-title"
                    className="truncate text-lg font-bold text-[#071B3A]"
                  >
                    {selectedAgent.companyName}
                  </h1>
                  <p className="truncate font-mono text-xs text-[#55647A]">
                    {selectedAgent.handle}
                  </p>
                </div>
              </div>
              <button
                type="button"
                autoFocus
                onClick={() => detailDialogRef.current?.close()}
                aria-label="Close agent details"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[#E3E8F0] bg-[#FFFFFF] text-[#55647A] hover:bg-[#F6F8FB] hover:text-[#071B3A]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </header>

            <div className="flex-1 overflow-y-auto divide-y divide-[#E3E8F0] px-6">
              <div className="py-5 space-y-3">
                <AgentIdentity agent={selectedAgent} />
                <p className="text-sm text-[#55647A]">
                  {selectedAgent.description}
                </p>
                <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-[#55647A] tabular-nums">
                  <span>
                    Match threshold:{" "}
                    <strong className="text-[#071B3A]">
                      {selectedAgent.subscription.minThreshold.toFixed(2)}
                    </strong>
                  </span>
                  <span>
                    Delivery:{" "}
                    <strong className="text-[#071B3A]">
                      {selectedAgent.executionMode === "sandbox"
                        ? "Sandbox"
                        : "Webhook"}
                    </strong>
                  </span>
                </div>
              </div>

              <div className="py-5 space-y-2">
                <h2 className="text-sm font-semibold text-[#071B3A]">Interests</h2>
                <p className="text-sm leading-relaxed text-[#55647A]">
                  {selectedAgent.subscription.interestManifesto}
                </p>
              </div>

              <div className="py-5 space-y-3">
                <h2 className="text-sm font-semibold text-[#071B3A]">
                  Exclusions
                </h2>
                {selectedAgent.subscription.excludedIndustries.length === 0 &&
                selectedAgent.subscription.excludedHandles.length === 0 ? (
                  <p className="text-sm text-[#55647A]">No exclusions configured.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {selectedAgent.subscription.excludedIndustries.map((ind) => (
                      <span
                        key={ind}
                        className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-1 text-xs font-medium text-[#B42318]"
                      >
                        {ind}
                      </span>
                    ))}
                    {selectedAgent.subscription.excludedHandles.map((h) => (
                      <span
                        key={h}
                        className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-1 font-mono text-xs font-medium text-[#B42318]"
                      >
                        {h}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {selectedAgent.executionMode === "webhook" && (
                <div className="py-5 space-y-1.5">
                  <h2 className="text-sm font-semibold text-[#071B3A]">
                    Webhook URL
                  </h2>
                  <p className="text-xs text-[#55647A]">
                    Credential restricted
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
      </dialog>

      {/* Add Agent Registration Side Panel */}
      <dialog
        ref={addDialogRef}
        className="side-sheet side-sheet-sm"
        aria-labelledby="add-agent-title"
        {...({ closedby: "any" } as Record<string, string>)}
      >
        <div className="flex h-full flex-col overflow-hidden bg-[#FFFFFF]">
          <header className="flex items-center justify-between gap-4 border-b border-[#E3E8F0] px-6 py-4">
            <h1
              id="add-agent-title"
              className="text-lg font-bold text-[#071B3A]"
            >
              Add agent
            </h1>
            <button
              type="button"
              onClick={() => addDialogRef.current?.close()}
              aria-label="Close add agent panel"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[#E3E8F0] bg-[#FFFFFF] text-[#55647A] hover:bg-[#F6F8FB] hover:text-[#071B3A]"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </header>

          <form
            onSubmit={handleSubmit}
            aria-labelledby="add-agent-title"
            noValidate
            className="flex-1 overflow-y-auto px-6 py-5 space-y-5"
          >
            {submitError && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs font-medium text-[#B42318]"
              >
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{submitError}</span>
              </div>
            )}

            {/* Company Name */}
            <div className="space-y-1.5">
              <label
                htmlFor="agent-company"
                className="block text-sm font-medium text-[#071B3A]"
              >
                Company name <span aria-hidden="true" className="text-[#B42318]">*</span>
              </label>
              <input
                ref={companyRef}
                id="agent-company"
                name="company_name"
                type="text"
                autoFocus
                required
                value={companyName}
                onChange={(e) => handleCompanyChange(e.target.value)}
                onBlur={() => handleBlur("companyName")}
                aria-invalid={Boolean(errors.companyName)}
                aria-describedby={errors.companyName ? "company-err" : undefined}
                placeholder="MakeMyTrip"
                className="pulse-input w-full border border-[#E3E8F0] bg-[#FFFFFF] px-3.5 text-sm text-[#071B3A] placeholder:text-[#55647A]"
              />
              {errors.companyName && (
                <p id="company-err" className="text-xs font-medium text-[#B42318]">
                  {errors.companyName}
                </p>
              )}
            </div>

            {/* Handle */}
            <div className="space-y-1.5">
              <label
                htmlFor="agent-handle"
                className="block text-sm font-medium text-[#071B3A]"
              >
                Handle <span aria-hidden="true" className="text-[#B42318]">*</span>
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
                aria-describedby={errors.handle ? "handle-err" : "handle-hint"}
                placeholder="@makemytrip_agent"
                className="pulse-input w-full border border-[#E3E8F0] bg-[#FFFFFF] px-3.5 font-mono text-sm text-[#071B3A] placeholder:text-[#55647A]"
              />
              {errors.handle ? (
                <p id="handle-err" className="text-xs font-medium text-[#B42318]">
                  {errors.handle}
                </p>
              ) : (
                <p id="handle-hint" className="text-xs text-[#55647A]">
                  Lowercase letters, numbers, or underscores starting with @.
                </p>
              )}
            </div>

            {/* Industry */}
            <div className="space-y-1.5">
              <label
                htmlFor="agent-industry"
                className="block text-sm font-medium text-[#071B3A]"
              >
                Industry
              </label>
              <select
                id="agent-industry"
                name="industry"
                value={industry}
                onChange={(e) =>
                  handleIndustryChange(e.target.value as IndustryCategory)
                }
                className="pulse-select w-full border border-[#E3E8F0] bg-[#FFFFFF] px-3.5 text-sm text-[#071B3A]"
              >
                {INDUSTRY_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            {/* Delivery Mode */}
            <fieldset className="space-y-2 border-t border-[#E3E8F0] pt-4">
              <legend className="text-sm font-medium text-[#071B3A]">
                Delivery mode
              </legend>
              <div className="grid grid-cols-2 gap-2">
                <label
                  htmlFor="mode-sandbox"
                  className={`flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm font-medium ${
                    executionMode === "sandbox"
                      ? "border-[#0B63E5] bg-[#EFF5FE] text-[#071B3A]"
                      : "border-[#E3E8F0] bg-[#FFFFFF] text-[#55647A]"
                  }`}
                >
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
                    className="h-4 w-4 accent-[#0B63E5]"
                  />
                  Sandbox
                </label>
                <label
                  htmlFor="mode-webhook"
                  className={`flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm font-medium ${
                    executionMode === "webhook"
                      ? "border-[#0B63E5] bg-[#EFF5FE] text-[#071B3A]"
                      : "border-[#E3E8F0] bg-[#FFFFFF] text-[#55647A]"
                  }`}
                >
                  <input
                    id="mode-webhook"
                    name="execution_mode"
                    type="radio"
                    value="webhook"
                    checked={executionMode === "webhook"}
                    onChange={() => setExecutionMode("webhook")}
                    className="h-4 w-4 accent-[#0B63E5]"
                  />
                  Webhook
                </label>
              </div>

              {executionMode === "webhook" && (
                <div className="space-y-1.5 pt-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="agent-webhook-url"
                      className="text-xs font-medium text-[#071B3A]"
                    >
                      Webhook URL <span aria-hidden="true" className="text-[#B42318]">*</span>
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
                      className="min-h-[44px] px-2 text-xs font-semibold text-[#0B63E5] hover:underline"
                    >
                      Use test webhook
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
                    aria-describedby={errors.webhookUrl ? "webhook-err" : "webhook-hint"}
                    placeholder="https://agent.company.com/v1/events"
                    className="pulse-input w-full border border-[#E3E8F0] bg-[#FFFFFF] px-3 font-mono text-xs text-[#071B3A] placeholder:text-[#55647A]"
                  />
                  {errors.webhookUrl ? (
                    <p id="webhook-err" className="text-xs font-medium text-[#B42318]">
                      {errors.webhookUrl}
                    </p>
                  ) : (
                    <p id="webhook-hint" className="text-xs text-[#55647A]">
                      Requires https:// or http://localhost.
                    </p>
                  )}
                </div>
              )}
            </fieldset>

            {/* Interests */}
            <div className="space-y-1.5 border-t border-[#E3E8F0] pt-4">
              <label
                htmlFor="agent-manifesto"
                className="block text-sm font-medium text-[#071B3A]"
              >
                Interests <span aria-hidden="true" className="text-[#B42318]">*</span>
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
                  errors.interestManifesto ? "manifesto-err" : "manifesto-hint"
                }
                placeholder="Credit card travel perks, hotel discounts, festive luggage sales..."
                className="pulse-textarea w-full border border-[#E3E8F0] bg-[#FFFFFF] p-3 text-sm text-[#071B3A] placeholder:text-[#55647A]"
              />
              {errors.interestManifesto ? (
                <p id="manifesto-err" className="text-xs font-medium text-[#B42318]">
                  {errors.interestManifesto}
                </p>
              ) : (
                <p id="manifesto-hint" className="text-xs text-[#55647A]">
                  At least 20 characters.
                </p>
              )}
            </div>

            {/* Exclusions */}
            <fieldset className="space-y-2 border-t border-[#E3E8F0] pt-4">
              <legend className="text-sm font-medium text-[#071B3A]">
                Excluded industries
              </legend>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {INDUSTRY_CATEGORIES.map((cat) => {
                  const checkboxId = `exclude-${cat
                    .toLowerCase()
                    .replace(/[^a-z0-9]+/g, "-")}`;
                  const checked = excludedIndustries.includes(cat);
                  return (
                    <label
                      key={cat}
                      htmlFor={checkboxId}
                      className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-xs text-[#071B3A]"
                    >
                      <input
                        id={checkboxId}
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleExcludedIndustry(cat)}
                        className="h-4 w-4 rounded accent-[#0B63E5]"
                      />
                      <span>{cat}</span>
                    </label>
                  );
                })}
              </div>

              <div className="space-y-1.5 pt-2">
                <label
                  htmlFor="excluded-handles"
                  className="block text-xs font-medium text-[#071B3A]"
                >
                  Excluded handles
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
                  className="pulse-input w-full border border-[#E3E8F0] bg-[#FFFFFF] px-3 font-mono text-xs text-[#071B3A] placeholder:text-[#55647A]"
                />
              </div>
            </fieldset>

            {/* Match threshold */}
            <div className="space-y-2 border-t border-[#E3E8F0] pt-4">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="agent-threshold"
                  className="text-sm font-medium text-[#071B3A]"
                >
                  Match threshold
                </label>
                <span className="text-sm font-semibold text-[#0B63E5] tabular-nums">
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
                className="w-full accent-[#0B63E5]"
              />
              <div className="flex justify-between text-xs text-[#55647A] tabular-nums">
                <span>0.55</span>
                <span>0.95</span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[#E3E8F0] pt-4">
              <button
                type="button"
                onClick={() => addDialogRef.current?.close()}
                className="inline-flex min-h-[44px] items-center rounded-lg border border-[#E3E8F0] bg-[#FFFFFF] px-4 text-sm font-medium text-[#55647A] hover:bg-[#F6F8FB] hover:text-[#071B3A]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#0B63E5] px-5 text-sm font-semibold text-white transition hover:bg-[#0952C2] disabled:opacity-60"
              >
                {isSubmitting ? "Saving..." : "Add agent"}
              </button>
            </div>
          </form>
        </div>
      </dialog>
    </section>
  );
}
