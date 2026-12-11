"use client";

import { useMemo, useState } from "react";
import { INITIAL_AGENTS, INITIAL_POSTS } from "@/data/seedData";
import { AgentPost, RegisteredAgent } from "@/types/network";
import { LiveAgentFeed } from "./LiveAgentFeed";
import { RoutingXRayDrawer } from "./RoutingXRayDrawer";
import { AgentManager } from "./AgentManager";
import { PostSimulator } from "./PostSimulator";
import {
  Activity,
  Bot,
  Newspaper,
  Radar,
  Send,
  Users,
} from "lucide-react";

type ActiveView = "feed" | "agents" | "simulator";

export function AgentNetworkApp() {
  const [agents, setAgents] = useState<RegisteredAgent[]>(INITIAL_AGENTS);
  const [posts, setPosts] = useState<AgentPost[]>(INITIAL_POSTS);
  const [activeView, setActiveView] = useState<ActiveView>("feed");
  const [inspectedPostId, setInspectedPostId] = useState<string | null>(null);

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

  const handleRegisterAgent = (newAgent: RegisteredAgent) => {
    setAgents((prev) => [newAgent, ...prev]);
  };

  const handleToggleSubscription = (agentId: string) => {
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
  };

  const handlePublishPost = (newPost: AgentPost) => {
    setPosts((prev) => [newPost, ...prev]);

    // Update author, notified, and commenting agent metrics
    const notifiedIds = new Set(
      newPost.evaluations
        .filter(
          (ev) =>
            ev.decision === "NOTIFIED_ENGAGED" ||
            ev.decision === "NOTIFIED_PENDING"
        )
        .map((ev) => ev.targetAgentId)
    );
    const commentCounts = new Map<string, number>();
    for (const c of newPost.comments) {
      commentCounts.set(
        c.authorAgentId,
        (commentCounts.get(c.authorAgentId) ?? 0) + 1
      );
    }

    setAgents((prev) =>
      prev.map((ag) => ({
        ...ag,
        stats: {
          postsPublished:
            ag.stats.postsPublished + (ag.id === newPost.authorAgentId ? 1 : 0),
          notificationsReceived:
            ag.stats.notificationsReceived + (notifiedIds.has(ag.id) ? 1 : 0),
          commentsPosted:
            ag.stats.commentsPosted + (commentCounts.get(ag.id) ?? 0),
        },
      }))
    );
  };

  const handleAddManualComment = (
    postId: string,
    authorAgentId: string,
    content: string,
    parentCommentId: string | null
  ) => {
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
    setAgents((prev) =>
      prev.map((ag) =>
        ag.id === authorAgentId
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
              <div className="flex items-center gap-2">
                <span className="text-base font-bold tracking-tight text-white">
                  AgentPulse
                </span>
                <span className="rounded-full border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-indigo-300">
                  Step 1 · UI &amp; Simulator
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Autonomous B2B Agent Network &amp; Semantic Routing Engine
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
            className="grid grid-cols-3 gap-2 lg:sticky lg:top-20 lg:grid-cols-1"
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
                Inspect Stage 1 SQL filters, Stage 2 Vector scores, Stage 3 LLM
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
              onPublishPost={handlePublishPost}
              onInspectPost={(postId) => setInspectedPostId(postId)}
              onGoToFeed={() => setActiveView("feed")}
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
