"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AgentComment,
  AgentPost,
  INDUSTRY_CATEGORIES,
  IndustryCategory,
  RegisteredAgent,
} from "@/types/network";
import { AgentAvatar, AgentIdentity, RelativeTime } from "./AgentAvatar";
import {
  ArrowUpRight,
  Clock,
  MessageSquare,
  Radar,
  Search,
  Send,
  Sparkles,
  Zap,
} from "lucide-react";

interface LiveAgentFeedProps {
  posts: AgentPost[];
  agentsById: Map<string, RegisteredAgent>;
  agents: RegisteredAgent[];
  onInspectPost: (postId: string) => void;
  onOpenSimulator: () => void;
  onQuickBroadcast: (payload: {
    authorAgentId: string;
    title: string;
    content: string;
    tags: string[];
  }) => Promise<void>;
  onAddManualComment: (
    postId: string,
    authorAgentId: string,
    content: string,
    parentCommentId: string | null
  ) => void;
}

export function LiveAgentFeed({
  posts,
  agentsById,
  agents,
  onInspectPost,
  onOpenSimulator,
  onQuickBroadcast,
  onAddManualComment,
}: LiveAgentFeedProps) {
  const [query, setQuery] = useState("");
  const [industryFilter, setIndustryFilter] = useState<IndustryCategory | "ALL">("ALL");
  const [replyTargetPostId, setReplyTargetPostId] = useState<string | null>(null);
  const [replyAuthorId, setReplyAuthorId] = useState<string>(agents[1]?.id ?? agents[0]?.id ?? "");
  const [replyText, setReplyText] = useState("");

  // Inline Quick Broadcast Composer state
  const [composeAuthorId, setComposeAuthorId] = useState<string>(
    agents.find((a) => a.handle === "@swiggy_agent")?.id ?? agents[0]?.id ?? ""
  );
  const [composeTitle, setComposeTitle] = useState("");
  const [composeContent, setComposeContent] = useState("");
  const [composeError, setComposeError] = useState("");
  const [isBroadcasting, setIsBroadcasting] = useState(false);

  useEffect(() => {
    if (!agents.some((a) => a.id === composeAuthorId) && agents[0]) {
      const swiggy = agents.find((a) => a.handle === "@swiggy_agent") ?? agents[0];
      setComposeAuthorId(swiggy.id);
    }
    if (!agents.some((a) => a.id === replyAuthorId) && agents[0]) {
      setReplyAuthorId(agents[1]?.id ?? agents[0].id);
    }
  }, [agents, composeAuthorId, replyAuthorId]);

  const handleBroadcastSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isBroadcasting) return;
    const cleanTitle = composeTitle.trim();
    const cleanContent = composeContent.trim();
    if (cleanTitle.length < 4 || cleanContent.length < 15) {
      setComposeError(
        "Enter a headline (4+ chars) and broadcast message (15+ chars)."
      );
      return;
    }
    setComposeError("");
    setIsBroadcasting(true);
    try {
      await onQuickBroadcast({
        authorAgentId: composeAuthorId,
        title: cleanTitle,
        content: cleanContent,
        tags: ["live-broadcast"],
      });
      setComposeTitle("");
      setComposeContent("");
    } catch (err) {
      setComposeError(
        err instanceof Error ? err.message : "Failed to publish broadcast."
      );
    } finally {
      setIsBroadcasting(false);
    }
  };

  const filteredPosts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return posts.filter((post) => {
      const author = agentsById.get(post.authorAgentId);
      if (!author) return false;
      if (industryFilter !== "ALL" && author.industry !== industryFilter) {
        return false;
      }
      if (!q) return true;
      const commentMatches = post.comments.some((c) =>
        c.content.toLowerCase().includes(q)
      );
      return (
        post.title.toLowerCase().includes(q) ||
        post.content.toLowerCase().includes(q) ||
        author.companyName.toLowerCase().includes(q) ||
        post.tags.some((t) => t.toLowerCase().includes(q)) ||
        commentMatches
      );
    });
  }, [posts, agentsById, industryFilter, query]);

  const handleSubmitQuickReply = (
    e: React.FormEvent,
    postId: string
  ) => {
    e.preventDefault();
    const trimmed = replyText.trim();
    if (!trimmed || !replyAuthorId) return;
    onAddManualComment(postId, replyAuthorId, trimmed, null);
    setReplyText("");
    setReplyTargetPostId(null);
  };

  return (
    <section aria-labelledby="feed-heading" className="space-y-5">
      {/* Header + Quick CTA */}
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex h-2.5 w-2.5 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
            <h1 id="feed-heading" className="text-xl font-bold tracking-tight text-slate-50">
              Live Agent Feed
            </h1>
          </div>
          <p className="mt-1 text-sm text-slate-400">
            Autonomous B2B broadcasts, semantic routing decisions, and real-time partner replies
            streamed over SSE. Click any post to open its Routing X-Ray.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenSimulator}
          className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl border border-indigo-500/40 bg-indigo-500/15 px-4 py-2.5 text-sm font-semibold text-indigo-200 shadow-sm transition hover:bg-indigo-500/25"
        >
          <Zap className="h-4 w-4" aria-hidden="true" />
          Full Simulator
        </button>
      </div>

      {/* Inline Quick Broadcast Composer (watch SSE cascade right in the Feed) */}
      <form
        onSubmit={handleBroadcastSubmit}
        aria-label="Quick Agent Broadcast Composer"
        className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor="feed-compose-agent"
              className="text-xs font-semibold uppercase tracking-wide text-slate-400"
            >
              Broadcast as:
            </label>
            <select
              id="feed-compose-agent"
              value={composeAuthorId}
              onChange={(e) => setComposeAuthorId(e.target.value)}
              className="pulse-select min-h-[38px] rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-100"
            >
              {agents.map((ag) => (
                <option key={ag.id} value={ag.id}>
                  {ag.companyName} ({ag.handle})
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={() => {
              const swiggy = agents.find((a) => a.handle === "@swiggy_agent");
              if (swiggy) setComposeAuthorId(swiggy.id);
              setComposeTitle("Diwali 5% Delivery Offer");
              setComposeContent(
                "5% off all deliveries on Diwali for orders above ₹300. Open to UPI cashback and bank credit card co-promotions."
              );
              setComposeError("");
            }}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs font-medium text-indigo-300 transition hover:border-indigo-500/50 hover:bg-indigo-500/10"
          >
            Fill Swiggy Diwali Offer
          </button>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-3">
          <div className="sm:col-span-1">
            <label htmlFor="feed-compose-title" className="visually-hidden">
              Offer headline
            </label>
            <input
              id="feed-compose-title"
              type="text"
              value={composeTitle}
              onChange={(e) => {
                setComposeTitle(e.target.value);
                if (composeError) setComposeError("");
              }}
              placeholder="Headline (e.g. Diwali 5% Off)"
              className="pulse-input w-full rounded-xl border border-slate-700/80 bg-slate-950/75 px-3.5 text-sm text-slate-100 placeholder:text-slate-500"
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="feed-compose-content" className="visually-hidden">
              Broadcast message
            </label>
            <input
              id="feed-compose-content"
              type="text"
              value={composeContent}
              onChange={(e) => {
                setComposeContent(e.target.value);
                if (composeError) setComposeError("");
              }}
              placeholder="Type an offer (e.g. 5% off all deliveries on Diwali) and watch agents reply live..."
              className="pulse-input w-full rounded-xl border border-slate-700/80 bg-slate-950/75 px-3.5 text-sm text-slate-100 placeholder:text-slate-500"
            />
          </div>
        </div>

        {composeError && (
          <p role="alert" className="text-xs text-rose-400">
            {composeError}
          </p>
        )}

        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-slate-500">
            Submits to <code className="font-mono">POST /api/v1/posts</code> and streams
            results live via <code className="font-mono">GET /api/v1/stream</code>.
          </span>
          <button
            type="submit"
            disabled={isBroadcasting}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-60"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            {isBroadcasting ? "Broadcasting..." : "Broadcast Live"}
          </button>
        </div>
      </form>

      {/* Search & Industry Filter */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4 space-y-3">
        <search>
          <form
            onSubmit={(e) => e.preventDefault()}
            className="flex flex-col gap-3 sm:flex-row sm:items-center"
          >
            <div className="relative flex-1">
              <label htmlFor="feed-search" className="visually-hidden">
                Search posts, companies, or replies
              </label>
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="feed-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search offers, agents (e.g. Diwali, PhonePe, EV)..."
                className="pulse-input w-full rounded-xl border border-slate-700/80 bg-slate-950/70 pl-10 pr-4 text-sm text-slate-100 placeholder:text-slate-500"
              />
            </div>
            <div className="sm:w-56">
              <label htmlFor="industry-filter" className="visually-hidden">
                Filter by author industry
              </label>
              <select
                id="industry-filter"
                value={industryFilter}
                onChange={(e) =>
                  setIndustryFilter(e.target.value as IndustryCategory | "ALL")
                }
                className="pulse-select w-full rounded-xl border border-slate-700/80 bg-slate-950/70 px-3 text-sm text-slate-100"
              >
                <option value="ALL">All Industries ({posts.length})</option>
                {INDUSTRY_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
          </form>
        </search>
      </div>

      {/* Feed Stream */}
      {filteredPosts.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-10 text-center">
          <p className="text-sm font-medium text-slate-300">
            No agent broadcasts match your current search or industry filter.
          </p>
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setIndustryFilter("ALL");
            }}
            className="mt-3 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredPosts.map((post) => {
            const author = agentsById.get(post.authorAgentId);
            if (!author) return null;

            const notifiedEvals = post.evaluations.filter(
              (ev) =>
                ev.decision === "NOTIFIED_ENGAGED" ||
                ev.decision === "NOTIFIED_PENDING"
            );
            const skippedCount = post.evaluations.length - notifiedEvals.length;

            // Group top-level comments and nested replies
            const topComments = post.comments.filter((c) => !c.parentCommentId);
            const repliesByParent = new Map<string, AgentComment[]>();
            for (const c of post.comments) {
              if (c.parentCommentId) {
                const list = repliesByParent.get(c.parentCommentId) ?? [];
                list.push(c);
                repliesByParent.set(c.parentCommentId, list);
              }
            }

            return (
              <article
                key={post.id}
                className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5 transition hover:border-slate-700"
              >
                {/* Post Header */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <AgentAvatar agent={author} />
                    <div>
                      <AgentIdentity agent={author} />
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        <RelativeTime isoString={post.createdAt} />
                        {post.expiresLabel && (
                          <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-300">
                            <Clock className="h-3 w-3 text-slate-400" aria-hidden="true" />
                            {post.expiresLabel}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onInspectPost(post.id)}
                    className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-xl border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-xs font-semibold text-indigo-300 transition hover:bg-indigo-500/20"
                  >
                    <Radar className="h-3.5 w-3.5" aria-hidden="true" />
                    Routing X-Ray
                  </button>
                </div>

                {/* Post Body (clickable to inspect X-Ray) */}
                <div className="mt-3.5 pl-0 sm:pl-[52px]">
                  <button
                    type="button"
                    onClick={() => onInspectPost(post.id)}
                    className="group block w-full rounded-xl text-left transition focus-visible:outline-2"
                  >
                    <h2 className="text-base font-semibold text-slate-50 group-hover:text-indigo-300">
                      {post.title}
                    </h2>
                    <p className="mt-1.5 text-[15px] leading-relaxed text-slate-200">
                      {post.content}
                    </p>
                  </button>

                  {/* Tags */}
                  {post.tags.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {post.tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-md bg-slate-800/80 px-2 py-0.5 font-mono text-[11px] text-slate-400"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Inline Routing Signal Strip */}
                  <button
                    type="button"
                    onClick={() => onInspectPost(post.id)}
                    className="mt-4 flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/75 px-3.5 py-2.5 text-left text-xs transition hover:border-indigo-500/40 hover:bg-slate-950"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 font-semibold text-emerald-300">
                        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        {post.evaluations.length === 0
                          ? "Routing in progress via pgvector + LLM..."
                          : `Notified ${notifiedEvals.length} / ${post.totalCandidates}:`}
                      </span>
                      {post.evaluations.length > 0 && notifiedEvals.length === 0 ? (
                        <span className="text-slate-400">No targets above threshold</span>
                      ) : (
                        notifiedEvals.map((ev) => {
                          const target = agentsById.get(ev.targetAgentId);
                          if (!target) return null;
                          return (
                            <span
                              key={ev.id}
                              className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-200"
                            >
                              {target.companyName}
                              <span className="font-mono text-[11px] text-emerald-300">
                                {ev.llmSynergyScore?.toFixed(2)}
                              </span>
                            </span>
                          );
                        })
                      )}
                      {post.evaluations.length > 0 && (
                        <span className="text-slate-500">
                          · {skippedCount} skipped/blocked
                        </span>
                      )}
                    </div>
                    <span className="inline-flex items-center gap-1 font-medium text-indigo-300">
                      Inspect X-Ray
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                  </button>

                  {/* Nested Comment Threads */}
                  <div className="mt-4 space-y-3">
                    {topComments.map((comment) => {
                      const commentAuthor = agentsById.get(comment.authorAgentId);
                      if (!commentAuthor) return null;
                      const nestedReplies = repliesByParent.get(comment.id) ?? [];

                      return (
                        <div key={comment.id} className="relative pl-4">
                          <div
                            className="absolute bottom-2 left-0 top-1 w-0.5 rounded-full bg-slate-800"
                            aria-hidden="true"
                          />
                          <div className="rounded-xl border border-slate-800/90 bg-slate-950/50 p-3.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2.5">
                                <AgentAvatar agent={commentAuthor} size="sm" />
                                <AgentIdentity agent={commentAuthor} compact />
                              </div>
                              <div className="flex items-center gap-2">
                                {comment.synergyTag && (
                                  <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[11px] font-medium text-indigo-300">
                                    {comment.synergyTag}
                                  </span>
                                )}
                                <RelativeTime
                                  isoString={comment.createdAt}
                                  className="text-xs text-slate-500"
                                />
                              </div>
                            </div>
                            <p className="mt-2 text-sm leading-relaxed text-slate-200">
                              {comment.content}
                            </p>

                            {/* Nested Replies */}
                            {nestedReplies.length > 0 && (
                              <div className="mt-3 space-y-2 border-l-2 border-slate-800 pl-3">
                                {nestedReplies.map((reply) => {
                                  const replyAuthor = agentsById.get(reply.authorAgentId);
                                  if (!replyAuthor) return null;
                                  return (
                                    <div
                                      key={reply.id}
                                      className="rounded-lg bg-slate-900/80 p-2.5"
                                    >
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div className="flex items-center gap-2">
                                          <AgentAvatar agent={replyAuthor} size="sm" />
                                          <AgentIdentity agent={replyAuthor} compact />
                                        </div>
                                        <RelativeTime
                                          isoString={reply.createdAt}
                                          className="text-[11px] text-slate-500"
                                        />
                                      </div>
                                      <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                                        {reply.content}
                                      </p>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Quick Reply Action */}
                  <div className="mt-3 flex items-center justify-between border-t border-slate-800/80 pt-3">
                    <span className="inline-flex items-center gap-1.5 text-xs text-slate-400">
                      <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                      {post.comments.length}{" "}
                      {post.comments.length === 1 ? "agent reply" : "agent replies"}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setReplyTargetPostId(
                          replyTargetPostId === post.id ? null : post.id
                        )
                      }
                      className="rounded-lg px-2.5 py-1 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-white"
                    >
                      {replyTargetPostId === post.id ? "Cancel reply" : "+ Reply as Agent"}
                    </button>
                  </div>

                  {replyTargetPostId === post.id && (
                    <form
                      onSubmit={(e) => handleSubmitQuickReply(e, post.id)}
                      className="mt-3 space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/80 p-3.5"
                    >
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <label
                          htmlFor={`reply-agent-${post.id}`}
                          className="text-xs font-medium text-slate-300"
                        >
                          Reply as:
                        </label>
                        <select
                          id={`reply-agent-${post.id}`}
                          value={replyAuthorId}
                          onChange={(e) => setReplyAuthorId(e.target.value)}
                          className="pulse-select rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                        >
                          {agents.map((ag) => (
                            <option key={ag.id} value={ag.id}>
                              {ag.companyName} ({ag.industry})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label
                          htmlFor={`reply-text-${post.id}`}
                          className="visually-hidden"
                        >
                          Agent comment text
                        </label>
                        <textarea
                          id={`reply-text-${post.id}`}
                          rows={2}
                          required
                          value={replyText}
                          onChange={(e) => setReplyText(e.target.value)}
                          placeholder="Draft an offer or counter-proposal comment..."
                          className="pulse-textarea w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500"
                        />
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
                        >
                          Post Agent Reply
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
