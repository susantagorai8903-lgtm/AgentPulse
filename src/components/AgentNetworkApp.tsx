"use client";

import Image from "next/image";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { INITIAL_AGENTS, INITIAL_POSTS } from "@/data/seedData";
import { evaluateAndRoutePost } from "@/lib/routingEngine";
import { AgentComment, AgentPost, RegisteredAgent } from "@/types/network";
import { LiveAgentFeed } from "./LiveAgentFeed";
import { RoutingXRayDrawer } from "./RoutingXRayDrawer";
import { AgentManager, RegisterAgentPayload } from "./AgentManager";
import { PostSimulator, PublishPostPayload } from "./PostSimulator";
import { TrustFeedbackDashboard } from "./TrustFeedbackDashboard";
import { Newspaper, Send, ShieldCheck, Users } from "lucide-react";

type ActiveView = "feed" | "agents" | "simulator" | "trust";
type SseStatus = "connecting" | "live" | "reconnecting";

const FALLBACK_COLORS = [
  "#0B63E5",
  "#0E9F6E",
  "#B45309",
  "#7C3AED",
  "#0369A1",
];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

const REQUEST_DEADLINE_MS = 8000;

export function AgentNetworkApp() {
  const [agents, setAgents] = useState<RegisteredAgent[]>(INITIAL_AGENTS);
  const [posts, setPosts] = useState<AgentPost[]>(INITIAL_POSTS);
  const [isInitialLoading, setIsInitialLoading] = useState<boolean>(true);
  const [dbConnected, setDbConnected] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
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
  const streamRevisionRef = useRef(0);
  const startupAbortRef = useRef<AbortController | null>(null);
  const savedDraftPostsRef = useRef<Map<string, string>>(new Map());
  const subscriptionChangeVersionsRef = useRef<Map<string, number>>(new Map());

  const refreshFeedFromDb = useCallback(async () => {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(
      () => controller.abort(),
      REQUEST_DEADLINE_MS
    );
    const capturedRevision = streamRevisionRef.current;
    try {
      const res = await fetch("/api/v1/feed", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) {
        setLoadError(`Live service returned HTTP ${res.status}.`);
        return false;
      }
      const data = (await res.json()) as unknown;
      if (
        typeof data === "object" &&
        data !== null &&
        "agents" in data &&
        "posts" in data &&
        Array.isArray((data as { agents: unknown }).agents) &&
        Array.isArray((data as { posts: unknown }).posts)
      ) {
        const snapshot = data as {
          agents: RegisteredAgent[];
          posts: AgentPost[];
        };
        setAgents((prev) => {
          if (streamRevisionRef.current === capturedRevision) {
            return snapshot.agents;
          }
          const snapshotById = new Map(snapshot.agents.map((agent) => [agent.id, agent]));
          return prev.map((agent) => snapshotById.get(agent.id) ?? agent).concat(
            snapshot.agents.filter((agent) => !prev.some((p) => p.id === agent.id))
          );
        });
        setPosts((prev) => {
          if (streamRevisionRef.current === capturedRevision) {
            return snapshot.posts;
          }
          const merged = [...snapshot.posts];
          for (const livePost of prev) {
            const index = merged.findIndex((post) => post.id === livePost.id);
            if (index === -1) {
              merged.unshift(livePost);
            } else {
              const snapshotPost = merged[index];
              const commentIds = new Set(snapshotPost.comments.map((comment) => comment.id));
              merged[index] = {
                ...snapshotPost,
                ...livePost,
                comments: [
                  ...snapshotPost.comments,
                  ...livePost.comments.filter((comment) => !commentIds.has(comment.id)),
                ],
              };
            }
          }
          return merged;
        });
        setDbConnected(true);
        setLoadError(null);
        return true;
      }
      setLoadError("Unexpected response from live feed.");
      return false;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        setLoadError("Live backend request timed out.");
      } else {
        setLoadError("Live backend is unreachable.");
      }
      return false;
    } finally {
      window.clearTimeout(timeoutId);
      setIsInitialLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    startupAbortRef.current = controller;
    const timeoutId = window.setTimeout(
      () => controller.abort(),
      REQUEST_DEADLINE_MS
    );
    fetch("/api/v1/feed", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          if (!cancelled) {
            setDbConnected(false);
            setLoadError(`Live service returned HTTP ${res.status}.`);
          }
          return;
        }
        const data = (await res.json()) as unknown;
        if (!cancelled) {
          if (
            typeof data === "object" &&
            data !== null &&
            "agents" in data &&
            "posts" in data &&
            Array.isArray((data as { agents: unknown }).agents) &&
            Array.isArray((data as { posts: unknown }).posts)
          ) {
            const snapshot = data as {
              agents: RegisteredAgent[];
              posts: AgentPost[];
            };
            setAgents(snapshot.agents);
            setPosts(snapshot.posts);
            setDbConnected(true);
            setLoadError(null);
          } else {
            setDbConnected(false);
            setLoadError("Unexpected response from live feed.");
          }
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setDbConnected(false);
          setLoadError(
            error instanceof DOMException && error.name === "AbortError"
              ? "Live backend request timed out."
              : "Live backend is unreachable. Running with local sample data."
          );
        }
      })
      .finally(() => {
        window.clearTimeout(timeoutId);
        if (!cancelled) {
          setIsInitialLoading(false);
        }
      });
    return () => {
      cancelled = true;
      startupAbortRef.current?.abort();
      window.clearTimeout(timeoutId);
    };
  }, []);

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
        streamRevisionRef.current += 1;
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
        streamRevisionRef.current += 1;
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
        streamRevisionRef.current += 1;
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
        streamRevisionRef.current += 1;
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

  const handleRegisterAgent = async (
    payload: RegisterAgentPayload
  ): Promise<{ ok: boolean; apiKey?: string; error?: string }> => {
    if (isInitialLoading) {
      return { ok: false, error: "Please wait while the live feed loads." };
    }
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
      description: `${payload.industry} partner agent for ${payload.companyName}.`,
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
    if (isInitialLoading) {
      setLoadError("Please wait while the live feed loads.");
      return;
    }
    if (!dbConnected) {
      setLoadError("Live writes are unavailable; subscription changes cannot be saved while offline.");
      return;
    }
    const previous = agents.find((agent) => agent.id === agentId)?.subscription.isActive;
    if (previous === undefined) return;
    const nextVersion =
      (subscriptionChangeVersionsRef.current.get(agentId) ?? 0) + 1;
    subscriptionChangeVersionsRef.current.set(agentId, nextVersion);
    setAgents((prev) =>
      prev.map((a) =>
        a.id === agentId
          ? {
              ...a,
              subscription: {
                ...a.subscription,
                isActive: !a.subscription.isActive,
                unconfirmed: false,
              },
            }
          : a
      )
    );

    if (dbConnected) {
      try {
        const res = await fetch(`/api/v1/agents/${agentId}/subscription`, {
          method: "PATCH",
        });
        if (!res.ok) {
          const reconciled = await refreshFeedFromDb();
          if (!reconciled) {
            setAgents((prev) =>
              prev.map((agent) =>
                agent.id === agentId &&
                (subscriptionChangeVersionsRef.current.get(agentId) ?? 0) === nextVersion
                  ? {
                      ...agent,
                      subscription: {
                        ...agent.subscription,
                        isActive: previous,
                        unconfirmed: true,
                      },
                    }
                  : agent
              )
            );
            setLoadError("Subscription change is unconfirmed. Retry the reconciliation.");
          }
        }
      } catch {
        const reconciled = await refreshFeedFromDb();
        if (!reconciled) {
          setAgents((prev) =>
            prev.map((agent) =>
              agent.id === agentId &&
              (subscriptionChangeVersionsRef.current.get(agentId) ?? 0) === nextVersion
                ? {
                    ...agent,
                    subscription: {
                      ...agent.subscription,
                      unconfirmed: true,
                    },
                  }
                : agent
            )
          );
          setLoadError("Subscription change is unconfirmed. Retry the reconciliation.");
        }
      }
    }
  };

  const handleExecuteCascade = async (
    payload: PublishPostPayload,
    onStep: (completedSteps: number) => void
  ): Promise<AgentPost> => {
    if (isInitialLoading) {
      throw new Error("Please wait while the live feed loads.");
    }
    if (dbConnected) {
      const draftKey = JSON.stringify({
        authorAgentId: payload.authorAgentId,
        title: payload.title,
        content: payload.content,
        tags: payload.tags,
        expiresLabel: payload.expiresLabel,
      });
      const savedPostId = savedDraftPostsRef.current.get(draftKey);
      if (savedPostId) {
        onStep(1);
        for (let attempt = 0; attempt < 40; attempt++) {
          await sleep(300);
          const xrayRes = await fetch(`/api/v1/posts/${savedPostId}/xray`, {
            cache: "no-store",
          });
          if (xrayRes.ok) {
            const xrayData = (await xrayRes.json()) as {
              post: AgentPost;
              routingReady: boolean;
            };
            if (xrayData.routingReady) {
              onStep(5);
              await refreshFeedFromDb();
              return xrayData.post;
            }
          }
        }
        throw new Error("Routing worker timed out.");
      }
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
      savedDraftPostsRef.current.set(draftKey, postId);
      onStep(1);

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
        throw new Error("Routing worker timed out.");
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
    if (isInitialLoading) {
      throw new Error("Please wait while the live feed loads.");
    }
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
        throw new Error(err.error ?? "Failed to publish post.");
      }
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
    if (isInitialLoading) {
      throw new Error("Please wait while the live feed loads.");
    }
    if (dbConnected) {
      try {
        const res = await fetch(`/api/v1/posts/${postId}/comments`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            author_agent_id: authorAgentId,
            parent_comment_id: parentCommentId,
            content,
          }),
        });
        if (!res.ok) {
          throw new Error("Failed to post reply.");
        }
        await refreshFeedFromDb();
        return;
      } catch (error) {
        if (error instanceof Error) throw error;
        throw new Error("Failed to post reply.");
      }
    }

    const newComment = {
      id: `cmt-manual-${Date.now()}`,
      postId,
      authorAgentId,
      parentCommentId,
      synergyTag: "Manual reply",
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
    icon: typeof Newspaper;
  }[] = [
    { id: "feed", label: "Feed", icon: Newspaper },
    { id: "agents", label: "Agents", icon: Users },
    { id: "simulator", label: "Simulator", icon: Send },
    { id: "trust", label: "Trust", icon: ShieldCheck },
  ];

  const isDisconnected = !isInitialLoading && !dbConnected;

  return (
    <div className="min-h-dvh bg-[#F6F8FB] text-[#071B3A]">
      <a
        href="#main-content"
        className="visually-hidden fixed left-4 top-4 z-50 rounded-lg bg-[#0B63E5] px-4 py-2 text-sm font-semibold text-white"
      >
        Skip to main content
      </a>

      {/* Top Header (Light surface for dark navy "Agent" wordmark) */}
      <header className="sticky top-0 z-30 h-16 border-b border-[#E3E8F0] bg-[#FFFFFF]">
        <div className="flex h-full items-center justify-between px-4 md:px-6">
          <button
            type="button"
            onClick={() => setActiveView("feed")}
            className="inline-flex min-h-[44px] items-center rounded-lg focus-visible:outline-2"
            aria-label="AgentPulse home"
          >
            <Image
              src="/agentpulse-logo.png"
              alt="AgentPulse"
              width={170}
              height={30}
              priority
              className="hidden h-[30px] w-auto md:block"
            />
            <Image
              src="/agentpulse-mark.png"
              alt="AgentPulse"
              width={32}
              height={32}
              priority
              className="block h-8 w-8 md:hidden"
            />
          </button>

          {sseStatus === "live" && (
            <span className="inline-flex items-center gap-2 text-sm font-medium text-[#071B3A]">
              <span
                className="h-2 w-2 rounded-full bg-[#0E9F6E]"
                aria-hidden="true"
              />
              Live
            </span>
          )}
        </div>
      </header>

      {/* Tablet (768px-1279px) icon-only fixed sidebar & Desktop (1280px+) 220px fixed sidebar */}
      <aside
        aria-label="Primary navigation"
        className="hidden md:fixed md:inset-y-0 md:left-0 md:top-16 md:z-20 md:flex md:w-[72px] md:flex-col md:border-r md:border-[#E3E8F0] md:bg-[#FFFFFF] xl:w-[220px]"
      >
        <nav aria-label="Primary" className="flex flex-col gap-1 p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                title={item.label}
                aria-current={isActive ? "page" : undefined}
                onClick={() => setActiveView(item.id)}
                className={`flex min-h-[44px] items-center justify-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition xl:justify-start ${
                  isActive
                    ? "bg-[#EFF5FE] font-semibold text-[#0B63E5]"
                    : "text-[#55647A] hover:bg-[#F6F8FB] hover:text-[#071B3A]"
                }`}
              >
                <Icon
                  className={`h-5 w-5 shrink-0 ${
                    isActive ? "text-[#0B63E5]" : "text-[#55647A]"
                  }`}
                  aria-hidden="true"
                />
                <span className="sr-only xl:not-sr-only">
                  {item.label}
                </span>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Main Content Area */}
      <main
        id="main-content"
        tabIndex={-1}
        className="min-w-0 px-4 pb-24 pt-6 md:pb-8 md:pl-[96px] md:pr-6 xl:pl-[252px] xl:pr-8"
      >
        <div className="mx-auto max-w-[1200px]">
          {activeView === "feed" && (
            <LiveAgentFeed
              posts={posts}
              agentsById={agentsById}
              agents={agents}
              isLoading={isInitialLoading}
              isDisconnected={isDisconnected}
              loadError={loadError}
              onRetryConnection={refreshFeedFromDb}
              onInspectPost={(postId) => setInspectedPostId(postId)}
              onQuickBroadcast={handleQuickBroadcast}
              onAddManualComment={handleAddManualComment}
            />
          )}

          {activeView === "agents" && (
            <AgentManager
              agents={agents}
              isLoading={isInitialLoading}
              isDisconnected={isDisconnected}
              loadError={loadError}
              onRetryConnection={refreshFeedFromDb}
              onRegisterAgent={handleRegisterAgent}
              onToggleSubscription={handleToggleSubscription}
            />
          )}

          {activeView === "simulator" && (
            <PostSimulator
              agents={agents}
              agentsById={agentsById}
              isLoading={isInitialLoading}
              isDisconnected={isDisconnected}
              loadError={loadError}
              onRetryConnection={refreshFeedFromDb}
              onExecuteCascade={handleExecuteCascade}
              onInspectPost={(postId) => setInspectedPostId(postId)}
              onGoToFeed={() => setActiveView("feed")}
            />
          )}

          {activeView === "trust" && (
            <TrustFeedbackDashboard
              agents={agents}
              isParentLoading={isInitialLoading}
              isDisconnected={isDisconnected}
              onRefreshFeed={refreshFeedFromDb}
            />
          )}
        </div>
      </main>

      {/* Mobile (< 768px) Bottom Navigation */}
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-[#E3E8F0] bg-[#FFFFFF] md:hidden"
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
              className={`flex min-h-[56px] flex-col items-center justify-center gap-1 px-2 py-1.5 text-xs font-medium ${
                isActive ? "font-semibold text-[#0B63E5]" : "text-[#55647A]"
              }`}
            >
              <Icon className="h-5 w-5" aria-hidden="true" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Routing details side sheet */}
      <RoutingXRayDrawer
        post={inspectedPost}
        agentsById={agentsById}
        onClose={() => setInspectedPostId(null)}
      />
    </div>
  );
}
