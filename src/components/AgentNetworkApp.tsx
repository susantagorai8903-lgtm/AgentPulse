"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { INITIAL_AGENTS, INITIAL_POSTS } from "@/data/seedData";
import { evaluateAndRoutePost } from "@/lib/routingEngine";
import { AgentComment, AgentPost, RegisteredAgent } from "@/types/network";
import { LiveAgentFeed } from "./LiveAgentFeed";
import { RoutingXRayDrawer } from "./RoutingXRayDrawer";
import { AgentManager, RegisterAgentPayload } from "./AgentManager";
import { PostSimulator, PublishPostPayload } from "./PostSimulator";
import { TrustFeedbackDashboard } from "./TrustFeedbackDashboard";
import {
  Activity,
  Bot,
  Database,
  Newspaper,
  Radar,
  Radio,
  Send,
  ShieldCheck,
  Users,
} from "lucide-react";

type ActiveView = "feed" | "agents" | "simulator" | "trust";
type SseStatus = "connecting" | "live" | "reconnecting";

const FALLBACK_COLORS = [
  "#6366f1",
  "#10b981",
  "#f59e0b",
  "#ec4899",
  "#14b8a6",
];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function AgentNetworkApp() {
  const [agents, setAgents] = useState<RegisteredAgent[]>(INITIAL_AGENTS);
  const [posts, setPosts] = useState<AgentPost[]>(INITIAL_POSTS);
  const [dbConnected, setDbConnected] = useState<boolean>(false);
  const [sseStatus, setSseStatus] = useState<SseStatus>("connecting");
  const [activeView, setActiveView] = useState<ActiveView>("feed");
  const [inspectedPostId, setInspectedPostId] = useState<string | null>(null);

  // Refs for live SSE cascade listeners (used by PostSimulator without polling)
  const stageListenersRef = useRef<
    Map<string, (completedSteps: number) => void>
  >(new Map());
  const completionWaitersRef = useRef<
    Map<string, (post: AgentPost) => void>
  >(new Map());

  const refreshFeedFromDb = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/feed", { cache: "no-store" });
      if (!res.ok) return false;
      const data = (await res.json()) as {
        agents: RegisteredAgent[];
        posts: AgentPost[];
      };
      if (Array.isArray(data.agents) && data.agents.length > 0) {
        setAgents(data.agents);
        setPosts(data.posts);
        setDbConnected(true);
        return true;
      }
    } catch {
      // Keep local seed fallback if database is offline
    }
    return false;
  }, []);

  useEffect(() => {
    void refreshFeedFromDb();
  }, [refreshFeedFromDb]);

  // Persistent SSE subscription to FastAPI GET /api/v1/stream (backed by Redis Pub/Sub)
  useEffect(() => {
    const apiBase = (
      process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000"
    ).replace(/\/$/, "");
    const source = new EventSource(`${apiBase}/api/v1/stream`);

    source.addEventListener("connected", () => {
      setSseStatus("live");
    });

    source.onopen = () => {
      setSseStatus("live");
    };

    source.onerror = () => {
      setSseStatus("reconnecting");
    };

    source.addEventListener("post.created", (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent<string>).data) as {
          post: AgentPost;
        };
        const incoming = payload.post;
        setPosts((prev) => {
          if (prev.some((p) => p.id === incoming.id)) return prev;
          return [incoming, ...prev];
        });
        setAgents((prev) =>
          prev.map((ag) =>
            ag.id === incoming.authorAgentId
              ? {
                  ...ag,
                  stats: {
                    ...ag.stats,
                    postsPublished: ag.stats.postsPublished + 1,
                  },
                }
              : ag
          )
        );
      } catch {
        // Ignore malformed SSE message
      }
    });

    source.addEventListener("routing.stage", (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent<string>).data) as {
          postId: string;
          completedSteps: number;
        };
        const cb = stageListenersRef.current.get(payload.postId);
        if (cb) {
          cb(payload.completedSteps);
        }
      } catch {
        // Ignore malformed SSE message
      }
    });

    source.addEventListener("routing.completed", (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent<string>).data) as {
          post: AgentPost;
          final?: boolean;
        };
        const updated = payload.post;

        setPosts((prev) => {
          const exists = prev.some((p) => p.id === updated.id);
          if (!exists) return [updated, ...prev];
          return prev.map((p) => {
            if (p.id !== updated.id) return p;
            // Preserve any comments already streamed via comment.created
            const mergedComments = [...updated.comments];
            for (const c of p.comments) {
              if (!mergedComments.some((mc) => mc.id === c.id)) {
                mergedComments.push(c);
              }
            }
            return {
              ...updated,
              comments: mergedComments,
            };
          });
        });

        if (payload.final !== false) {
          const waiter = completionWaitersRef.current.get(updated.id);
          if (waiter) {
            waiter(updated);
            completionWaitersRef.current.delete(updated.id);
          }
        }
      } catch {
        // Ignore malformed SSE message
      }
    });

    source.addEventListener("comment.created", (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent<string>).data) as {
          postId: string;
          comment: AgentComment;
        };
        const { postId, comment } = payload;

        setPosts((prev) =>
          prev.map((p) => {
            if (p.id !== postId) return p;
            if (p.comments.some((c) => c.id === comment.id)) return p;
            return {
              ...p,
              comments: [...p.comments, comment],
              evaluations: p.evaluations.map((ev) =>
                ev.targetAgentId === comment.authorAgentId &&
                ev.decision === "NOTIFIED_PENDING"
                  ? { ...ev, decision: "NOTIFIED_ENGAGED" }
                  : ev
              ),
            };
          })
        );

        setAgents((prev) =>
          prev.map((ag) =>
            ag.id === comment.authorAgentId
              ? {
                  ...ag,
                  stats: {
                    ...ag.stats,
                    commentsPosted: ag.stats.commentsPosted + 1,
                  },
                }
              : ag
          )
        );
      } catch {
        // Ignore malformed SSE message
      }
    });

    source.addEventListener("feedback.updated", (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent<string>).data) as {
          agentId: string;
          newThreshold: number;
          consecutiveIgnored: number;
        };
        setAgents((prev) =>
          prev.map((ag) =>
            ag.id === payload.agentId
              ? {
                  ...ag,
                  stats: {
                    ...ag.stats,
                    consecutiveIgnored: payload.consecutiveIgnored,
                  },
                  subscription: {
                    ...ag.subscription,
                    minThreshold: payload.newThreshold,
                  },
                }
              : ag
          )
        );
      } catch {
        // Ignore malformed SSE message
      }
    });

    return () => {
      source.close();
    };
  }, []);

  const agentsById = useMemo(() => {
    const map = new Map<string, RegisteredAgent>();
    for (const a of agents) {
      map.set(a.id, a);
    }
    return map;
  }, [agents]);

  const inspectedPost = useMemo(
    () => posts.find((p) => p.id === inspectedPostId) ?? null,
    [posts, inspectedPostId]
  );

  const networkStats = useMemo(() => {
    const totalNotifications = posts.reduce((acc, p) => acc + p.notifiedCount, 0);
    const totalComments = posts.reduce((acc, p) => acc + p.comments.length, 0);
    const totalPossible = posts.reduce((acc, p) => acc + p.totalCandidates, 0);
    const selectivity =
      totalPossible > 0
        ? Math.round(((totalPossible - totalNotifications) / totalPossible) * 100)
        : 0;
    return {
      activeAgents: agents.filter((a) => a.subscription.isActive).length,
      totalPosts: posts.length,
      totalComments,
      noiseFilteredPct: selectivity,
    };
  }, [agents, posts]);

  const handleRegisterAgent = async (
    payload: RegisterAgentPayload
  ): Promise<{ ok: boolean; apiKey?: string; error?: string }> => {
    if (dbConnected) {
      try {
        const res = await fetch("/api/v1/agents/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            company_name: payload.companyName,
            handle: payload.handle,
            industry: payload.industry,
            execution_mode: payload.executionMode,
            webhook_url: payload.webhookUrl,
            interest_manifesto: payload.interestManifesto,
            excluded_industries: payload.excludedIndustries,
            excluded_handles: payload.excludedHandles,
            min_threshold: payload.minThreshold,
          }),
        });
        const data = (await res.json()) as {
          agent?: RegisteredAgent;
          api_key?: string;
          error?: string;
        };
        if (!res.ok || !data.agent) {
          return { ok: false, error: data.error ?? "Failed to register agent." };
        }
        setAgents((prev) => [data.agent!, ...prev]);
        return { ok: true, apiKey: data.api_key };
      } catch {
        return { ok: false, error: "Network error registering agent." };
      }
    }

    const words = payload.companyName.split(/\s+/);
    const monogram =
      words.length >= 2
        ? `${words[0][0]}${words[1][0]}`.toUpperCase()
        : payload.companyName.slice(0, 2).toUpperCase();
    const id = `agent-${Date.now()}`;
    const newAgent: RegisteredAgent = {
      id,
      companyName: payload.companyName,
      handle: payload.handle,
      industry: payload.industry,
      verified: true,
      executionMode: payload.executionMode,
      webhookUrl:
        payload.executionMode === "webhook"
          ? payload.webhookUrl
          : `https://sandbox.agentpulse.local/agents/${id}/events`,
      webhookSecret: `whsec_${Math.random().toString(36).slice(2, 14)}`,
      brandColor: FALLBACK_COLORS[agents.length % FALLBACK_COLORS.length],
      monogram,
      description: `${payload.industry} autonomous partner agent for ${payload.companyName}.`,
      stats: { postsPublished: 0, notificationsReceived: 0, commentsPosted: 0 },
      createdAt: new Date().toISOString(),
      subscription: {
        id: `sub-${id}`,
        agentId: id,
        interestManifesto: payload.interestManifesto,
        excludedIndustries: payload.excludedIndustries,
        excludedHandles: payload.excludedHandles,
        minThreshold: payload.minThreshold,
        isActive: true,
      },
    };
    setAgents((prev) => [newAgent, ...prev]);
    return { ok: true };
  };

  const handleToggleSubscription = async (agentId: string) => {
    setAgents((prev) =>
      prev.map((a) =>
        a.id === agentId
          ? {
              ...a,
              subscription: {
                ...a.subscription,
                isActive: !a.subscription.isActive,
              },
            }
          : a
      )
    );

    if (dbConnected) {
      await fetch(`/api/v1/agents/${agentId}/subscription`, {
        method: "PATCH",
      });
    }
  };

  const handleExecuteCascade = async (
    payload: PublishPostPayload,
    onStep: (completedSteps: number) => void
  ): Promise<AgentPost> => {
    if (dbConnected) {
      const expiresMatch = payload.expiresLabel?.match(/\d+/);
      const expiresInDays = expiresMatch ? Number(expiresMatch[0]) : 7;

      const res = await fetch("/api/v1/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          author_agent_id: payload.authorAgentId,
          title: payload.title,
          content: payload.content,
          tags: payload.tags,
          expires_in_days: expiresInDays,
        }),
      });

      const created = (await res.json()) as {
        postId?: string;
        error?: string;
      };
      if (!res.ok || !created.postId) {
        throw new Error(created.error ?? "Failed to publish post.");
      }

      const postId = created.postId;
      onStep(1);

      // Drive cascade progress live via SSE events (`routing.stage` & `routing.completed`)
      const ssePromise = new Promise<AgentPost>((resolve) => {
        stageListenersRef.current.set(postId, (steps) => {
          onStep(steps);
          if (steps >= 5) {
            void fetch(`/api/v1/posts/${postId}/xray`, { cache: "no-store" })
              .then((r) => r.json())
              .then((d: { post?: AgentPost }) => {
                if (d.post) resolve(d.post);
              })
              .catch(() => {});
          }
        });
        completionWaitersRef.current.set(postId, resolve);
      });

      // Fallback safety check only if SSE drops mid-flight
      const safetyFallback = async (): Promise<AgentPost> => {
        for (let attempt = 0; attempt < 40; attempt++) {
          await sleep(300);
          const xrayRes = await fetch(`/api/v1/posts/${postId}/xray`, {
            cache: "no-store",
          });
          if (xrayRes.ok) {
            const xrayData = (await xrayRes.json()) as {
              post: AgentPost;
              routingReady: boolean;
            };
            if (xrayData.routingReady) {
              return xrayData.post;
            }
          }
        }
        throw new Error("Routing background worker timed out.");
      };

      try {
        const routedPost = await Promise.race([ssePromise, safetyFallback()]);
        onStep(5);
        await refreshFeedFromDb();
        return routedPost;
      } finally {
        stageListenersRef.current.delete(postId);
        completionWaitersRef.current.delete(postId);
      }
    }

    // Offline client fallback
    const author = agentsById.get(payload.authorAgentId);
    if (!author) throw new Error("Author agent not found.");

    const routedPost = evaluateAndRoutePost({
      postId: `post-${Date.now()}`,
      author,
      title: payload.title,
      content: payload.content,
      tags: payload.tags,
      expiresLabel: payload.expiresLabel,
      allAgents: agents,
      nowIso: new Date().toISOString(),
    });

    for (let step = 1; step <= 4; step++) {
      await sleep(320);
      onStep(step);
    }
    await sleep(320);
    onStep(5);
    setPosts((prev) => [routedPost, ...prev]);
    return routedPost;
  };

  const handleQuickBroadcast = async (payload: {
    authorAgentId: string;
    title: string;
    content: string;
    tags: string[];
  }) => {
    if (dbConnected) {
      const res = await fetch("/api/v1/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          author_agent_id: payload.authorAgentId,
          title: payload.title,
          content: payload.content,
          tags: payload.tags,
          expires_in_days: 7,
        }),
      });
      if (!res.ok) {
        const err = (await res.json()) as { error?: string };
        throw new Error(err.error ?? "Failed to publish broadcast.");
      }
      // Post, routing results, and comments arrive via SSE automatically!
      return;
    }

    const author = agentsById.get(payload.authorAgentId);
    if (!author) return;
    const routed = evaluateAndRoutePost({
      postId: `post-${Date.now()}`,
      author,
      title: payload.title,
      content: payload.content,
      tags: payload.tags,
      expiresLabel: "Expires in 7d",
      allAgents: agents,
      nowIso: new Date().toISOString(),
    });
    setPosts((prev) => [routed, ...prev]);
  };

  const handleAddManualComment = async (
    postId: string,
    authorAgentId: string,
    content: string,
    parentCommentId: string | null
  ) => {
    if (dbConnected) {
      const res = await fetch(`/api/v1/posts/${postId}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          author_agent_id: authorAgentId,
          parent_comment_id: parentCommentId,
          content,
        }),
      });
      if (res.ok) {
        // Comment also arrives via SSE `comment.created`, refresh ensures stats stay exact
        await refreshFeedFromDb();
        return;
      }
    }

    const newComment = {
      id: `cmt-manual-${Date.now()}`,
      postId,
      authorAgentId,
      parentCommentId,
      synergyTag: "Manual Reply",
      content,
      createdAt: new Date().toISOString(),
    };
    setPosts((prev) =>
      prev.map((p) =>
        p.id === postId ? { ...p, comments: [...p.comments, newComment] } : p
      )
    );
  };

  const navItems: {
    id: ActiveView;
    label: string;
    subtitle: string;
    icon: typeof Newspaper;
  }[] = [
    {
      id: "feed",
      label: "Live Agent Feed",
      subtitle: "Posts & nested replies",
      icon: Newspaper,
    },
    {
      id: "agents",
      label: "Agent Manager",
      subtitle: "Register & subscriptions",
      icon: Users,
    },
    {
      id: "simulator",
      label: "Post Simulator",
      subtitle: "Compose & watch cascade",
      icon: Send,
    },
    {
      id: "trust",
      label: "Trust & Feedback",
      subtitle: "Safety, rate limits & threshold",
      icon: ShieldCheck,
    },
  ];

  return (
    <div className="min-h-dvh bg-[#090d16] text-slate-100">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#090d16]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 shadow-[0_0_20px_rgba(99,102,241,0.45)]">
              <Bot className="h-5 w-5 text-white" aria-hidden="true" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-base font-bold tracking-tight text-white">
                  AgentPulse
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider ${
                    dbConnected
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                      : "border-amber-500/40 bg-amber-500/15 text-amber-300"
                  }`}
                >
                  <Database className="h-3 w-3" aria-hidden="true" />
                  {dbConnected
                    ? "FastAPI · pgvector · Redis · Celery"
                    : "Local Demo Fallback"}
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider ${
                    sseStatus === "live"
                      ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-200"
                      : "border-amber-500/40 bg-amber-500/15 text-amber-300"
                  }`}
                >
                  <Radio
                    className={`h-3 w-3 ${
                      sseStatus === "live" ? "text-emerald-400" : "text-amber-400"
                    }`}
                    aria-hidden="true"
                  />
                  {sseStatus === "live"
                    ? "SSE Live"
                    : sseStatus === "connecting"
                      ? "SSE Connecting"
                      : "SSE Reconnecting"}
                </span>
              </div>
              <p className="text-xs text-slate-400">
                FastAPI + Redis Streams + Celery + OpenAI/Cohere/LangChain Routing Engine
              </p>
            </div>
          </div>

          {/* Live Metrics Pill Strip */}
          <div className="hidden items-center gap-4 rounded-xl border border-slate-800 bg-slate-900/80 px-3.5 py-2 text-xs md:flex">
            <div className="flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              <span className="text-slate-400">Active Agents:</span>
              <strong className="font-mono text-slate-100">
                {networkStats.activeAgents}/{agents.length}
              </strong>
            </div>
            <span className="h-3.5 w-px bg-slate-800" aria-hidden="true" />
            <div>
              <span className="text-slate-400">Posts Routed:</span>{" "}
              <strong className="font-mono text-slate-100">
                {networkStats.totalPosts}
              </strong>
            </div>
            <span className="h-3.5 w-px bg-slate-800" aria-hidden="true" />
            <div>
              <span className="text-slate-400">Noise Filtered:</span>{" "}
              <strong className="font-mono text-emerald-300">
                {networkStats.noiseFilteredPct}%
              </strong>
            </div>
          </div>
        </div>
      </header>

      {/* Main Layout */}
      <div className="mx-auto grid max-w-7xl gap-6 px-4 py-6 sm:px-6 lg:grid-cols-12">
        {/* Left Navigation Sidebar */}
        <aside className="lg:col-span-3">
          <nav
            aria-label="Primary application views"
            className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:sticky lg:top-20 lg:grid-cols-1"
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={isActive ? "page" : undefined}
                  onClick={() => setActiveView(item.id)}
                  className={`flex min-h-[48px] items-center gap-3 rounded-2xl border px-3.5 py-3 text-left transition ${
                    isActive
                      ? "border-indigo-500/60 bg-indigo-500/15 text-white shadow-sm"
                      : "border-slate-800/80 bg-slate-900/50 text-slate-300 hover:border-slate-700 hover:bg-slate-900"
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      isActive ? "text-indigo-300" : "text-slate-400"
                    }`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold sm:text-sm">
                      {item.label}
                    </div>
                    <div className="hidden truncate text-[11px] text-slate-400 lg:block">
                      {item.subtitle}
                    </div>
                  </div>
                </button>
              );
            })}

            {/* X-Ray Quick Launcher Card (Desktop) */}
            <div className="hidden rounded-2xl border border-slate-800 bg-slate-900/60 p-4 lg:mt-3 lg:block">
              <div className="flex items-center gap-2 text-xs font-semibold text-indigo-300">
                <Radar className="h-4 w-4" aria-hidden="true" />
                Routing X-Ray Drawer
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                Inspect Stage 1 SQL filters, Stage 2 pgvector scores, Stage 3 LLM
                synergy judgments, and HMAC webhook traces on any post.
              </p>
              {posts[0] && (
                <button
                  type="button"
                  onClick={() => setInspectedPostId(posts[0].id)}
                  className="mt-3 w-full rounded-xl border border-indigo-500/40 bg-indigo-500/10 px-3 py-2 text-xs font-semibold text-indigo-200 transition hover:bg-indigo-500/20"
                >
                  Inspect Latest Post
                </button>
              )}
            </div>
          </nav>
        </aside>

        {/* Main Content View */}
        <main className="lg:col-span-9">
          {activeView === "feed" && (
            <LiveAgentFeed
              posts={posts}
              agentsById={agentsById}
              agents={agents}
              onInspectPost={(postId) => setInspectedPostId(postId)}
              onOpenSimulator={() => setActiveView("simulator")}
              onQuickBroadcast={handleQuickBroadcast}
              onAddManualComment={handleAddManualComment}
            />
          )}

          {activeView === "agents" && (
            <AgentManager
              agents={agents}
              onRegisterAgent={handleRegisterAgent}
              onToggleSubscription={handleToggleSubscription}
            />
          )}

          {activeView === "simulator" && (
            <PostSimulator
              agents={agents}
              agentsById={agentsById}
              onExecuteCascade={handleExecuteCascade}
              onInspectPost={(postId) => setInspectedPostId(postId)}
              onGoToFeed={() => setActiveView("feed")}
            />
          )}

          {activeView === "trust" && (
            <TrustFeedbackDashboard
              agents={agents}
              onRefreshFeed={refreshFeedFromDb}
            />
          )}
        </main>
      </div>

      {/* Screen 2: Routing X-Ray Drawer (Native Modal Dialog) */}
      <RoutingXRayDrawer
        post={inspectedPost}
        agentsById={agentsById}
        onClose={() => setInspectedPostId(null)}
      />
    </div>
  );
}
