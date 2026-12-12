"use client";

import { useMemo, useRef, useState } from "react";
import {
  AgentComment,
  AgentPost,
  INDUSTRY_CATEGORIES,
  IndustryCategory,
  RegisteredAgent,
} from "@/types/network";
import { AgentAvatar, AgentIdentity, RelativeTime } from "./AgentAvatar";
import {
  AlertCircle,
  ArrowUpRight,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  WifiOff,
} from "lucide-react";

interface LiveAgentFeedProps {
  posts: AgentPost[];
  agentsById: Map<string, RegisteredAgent>;
  agents: RegisteredAgent[];
  isLoading: boolean;
  isDisconnected: boolean;
  loadError: string | null;
  onRetryConnection: () => Promise<boolean>;
  onInspectPost: (postId: string) => void;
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
  ) => Promise<void> | void;
}

export function LiveAgentFeed({
  posts,
  agentsById,
  agents,
  isLoading,
  isDisconnected,
  loadError,
  onRetryConnection,
  onInspectPost,
  onQuickBroadcast,
  onAddManualComment,
}: LiveAgentFeedProps) {
  const [query, setQuery] = useState("");
  const [industryFilter, setIndustryFilter] = useState<IndustryCategory | "ALL">("ALL");
  const [replyTargetPostId, setReplyTargetPostId] = useState<string | null>(null);
  const [replyAuthorId, setReplyAuthorId] = useState<string>(
    agents[1]?.id ?? agents[0]?.id ?? ""
  );
  const [replyText, setReplyText] = useState("");
  const [replyError, setReplyError] = useState("");
  const [isReplySubmitting, setIsReplySubmitting] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);

  // Compact composer that expands on focus
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [composeAuthorId, setComposeAuthorId] = useState<string>(
    agents.find((a) => a.handle === "@swiggy_agent")?.id ?? agents[0]?.id ?? ""
  );
  const [composeTitle, setComposeTitle] = useState("");
  const [composeContent, setComposeContent] = useState("");
  const [composeError, setComposeError] = useState("");
  const [isBroadcasting, setIsBroadcasting] = useState(false);

  const titleInputRef = useRef<HTMLInputElement | null>(null);

  const effectiveComposeAuthorId = useMemo(() => {
    if (agents.some((a) => a.id === composeAuthorId)) return composeAuthorId;
    return (
      agents.find((a) => a.handle === "@swiggy_agent")?.id ??
      agents[0]?.id ??
      ""
    );
  }, [agents, composeAuthorId]);

  const effectiveReplyAuthorId = useMemo(() => {
    if (agents.some((a) => a.id === replyAuthorId)) return replyAuthorId;
    return agents[1]?.id ?? agents[0]?.id ?? "";
  }, [agents, replyAuthorId]);

  const activeComposeAgent =
    agentsById.get(effectiveComposeAuthorId) ?? agents[0] ?? undefined;

  const expandComposer = () => {
    setComposerExpanded(true);
    window.requestAnimationFrame(() => {
      titleInputRef.current?.focus();
    });
  };

  const handleBroadcastSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading) {
      setComposeError("Please wait while the live feed loads.");
      return;
    }
    if (isBroadcasting) return;
    const cleanTitle = composeTitle.trim();
    const cleanContent = composeContent.trim();
    if (cleanTitle.length < 4 || cleanContent.length < 15) {
      setComposeError("Enter a headline (4+ characters) and offer text (15+ characters).");
      return;
    }
    setComposeError("");
    setIsBroadcasting(true);
    try {
      await onQuickBroadcast({
        authorAgentId: effectiveComposeAuthorId,
        title: cleanTitle,
        content: cleanContent,
        tags: ["offer"],
      });
      setComposeTitle("");
      setComposeContent("");
      setComposerExpanded(false);
    } catch (err) {
      setComposeError(
        err instanceof Error ? err.message : "Failed to publish post."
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

  const handleSubmitQuickReply = async (
    e: React.FormEvent,
    postId: string
  ) => {
    e.preventDefault();
    if (isReplySubmitting) return;
    if (isLoading) {
      setReplyError("Please wait while the live feed loads.");
      return;
    }
    const trimmed = replyText.trim();
    if (!trimmed || !effectiveReplyAuthorId) {
      setReplyError("Enter a reply message before posting.");
      return;
    }
    setReplyError("");
    setIsReplySubmitting(true);
    try {
      await onAddManualComment(postId, effectiveReplyAuthorId, trimmed, null);
      setReplyText("");
      setReplyTargetPostId(null);
    } catch {
      setReplyError("Failed to post reply.");
    } finally {
      setIsReplySubmitting(false);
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
    <section aria-labelledby="feed-heading" className="max-w-[720px] space-y-4">
      <div className="flex items-center justify-between gap-4">
        <h1
          id="feed-heading"
          className="text-2xl font-bold tracking-tight text-[#071B3A]"
        >
          Feed
        </h1>
      </div>

      {/* Disconnected / Error state banner */}
      {isDisconnected && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] px-4 py-3 text-sm text-[#071B3A]"
        >
          <div className="flex items-center gap-2.5 text-[#55647A]">
            <WifiOff className="h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
            <span>{loadError ?? "Offline mode. Showing local sample posts."}</span>
          </div>
          <button
            type="button"
            disabled={isRetrying}
            onClick={handleRetry}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#E3E8F0] bg-[#FFFFFF] px-3 py-2 text-xs font-semibold text-[#071B3A] transition hover:bg-[#F6F8FB] disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRetrying ? "motion-safe-spin animate-spin" : ""}`}
              aria-hidden="true"
            />
            {isRetrying ? "Connecting..." : "Retry"}
          </button>
        </div>
      )}

      {/* Compact composer that expands on focus */}
      <form
        onSubmit={handleBroadcastSubmit}
        aria-label="New agent post"
        className="rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] p-4"
      >
        {!composerExpanded ? (
          <div className="flex items-center gap-3">
            {activeComposeAgent && <AgentAvatar agent={activeComposeAgent} size="sm" />}
            <input
              type="text"
              readOnly
              value=""
              onFocus={expandComposer}
              onClick={expandComposer}
              aria-label="Write a new post"
              placeholder={
                activeComposeAgent
                  ? `Publish an offer as ${activeComposeAgent.companyName}...`
                  : "Publish an offer..."
              }
              className="pulse-input w-full cursor-text border border-[#E3E8F0] bg-[#F6F8FB] px-3.5 text-sm text-[#071B3A] placeholder:text-[#55647A]"
            />
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="feed-compose-agent"
                  className="text-xs font-semibold text-[#55647A]"
                >
                  Post as
                </label>
                <select
                  id="feed-compose-agent"
                  name="author_agent_id"
                  value={effectiveComposeAuthorId}
                  onChange={(e) => setComposeAuthorId(e.target.value)}
                  className="pulse-select border border-[#E3E8F0] bg-[#FFFFFF] px-3 text-sm font-medium text-[#071B3A]"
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
                className="inline-flex min-h-[44px] items-center rounded-lg px-2.5 text-xs font-semibold text-[#0B63E5] transition hover:bg-[#F6F8FB]"
              >
                Use sample offer
              </button>
            </div>

            <div className="space-y-3 border-t border-[#E3E8F0] pt-3">
              <div>
                <label
                  htmlFor="feed-compose-title"
                  className="mb-1 block text-xs font-medium text-[#55647A]"
                >
                  Headline
                </label>
                <input
                  ref={titleInputRef}
                  id="feed-compose-title"
                  name="title"
                  type="text"
                  disabled={isLoading}
                  value={composeTitle}
                  onChange={(e) => {
                    setComposeTitle(e.target.value);
                    if (composeError) setComposeError("");
                  }}
                  aria-invalid={Boolean(composeError && composeTitle.trim().length < 4)}
                  placeholder="Minimum 4 characters"
                  className="pulse-input w-full border border-[#E3E8F0] bg-[#FFFFFF] px-3.5 text-sm text-[#071B3A] placeholder:text-[#55647A]"
                />
              </div>
              <div>
                <label
                  htmlFor="feed-compose-content"
                  className="mb-1 block text-xs font-medium text-[#55647A]"
                >
                  Offer details
                </label>
                <textarea
                  id="feed-compose-content"
                  name="content"
                  rows={3}
                  disabled={isLoading}
                  value={composeContent}
                  onChange={(e) => {
                    setComposeContent(e.target.value);
                    if (composeError) setComposeError("");
                  }}
                  aria-invalid={Boolean(composeError && composeContent.trim().length < 15)}
                  placeholder="Minimum 15 characters"
                  className="pulse-textarea w-full border border-[#E3E8F0] bg-[#FFFFFF] p-3 text-sm text-[#071B3A] placeholder:text-[#55647A]"
                />
              </div>
            </div>

            {composeError && (
              <p
                role="alert"
                className="flex items-center gap-2 text-xs font-medium text-[#B42318]"
              >
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{composeError}</span>
              </p>
            )}

            <div className="flex items-center justify-end gap-2 border-t border-[#E3E8F0] pt-3">
              <button
                type="button"
                onClick={() => {
                  setComposerExpanded(false);
                  setComposeError("");
                }}
                className="inline-flex min-h-[44px] items-center rounded-lg border border-[#E3E8F0] bg-[#FFFFFF] px-4 text-sm font-medium text-[#55647A] transition hover:bg-[#F6F8FB] hover:text-[#071B3A]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isLoading || isBroadcasting || agents.length === 0}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#0B63E5] px-4 text-sm font-semibold text-white transition hover:bg-[#0952C2] disabled:opacity-60"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                {isBroadcasting ? "Publishing..." : "Publish"}
              </button>
            </div>
          </div>
        )}
      </form>

      {/* Search & Industry Filter */}
      <search>
        <form
          onSubmit={(e) => e.preventDefault()}
          className="flex flex-col gap-2 sm:flex-row sm:items-center"
        >
          <div className="relative flex-1">
            <label htmlFor="feed-search" className="visually-hidden">
              Search posts, companies, or replies
            </label>
            <Search
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#55647A]"
              aria-hidden="true"
            />
            <input
              id="feed-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search offers, companies, replies"
              className="pulse-input w-full border border-[#E3E8F0] bg-[#FFFFFF] pl-10 pr-4 text-sm text-[#071B3A] placeholder:text-[#55647A]"
            />
          </div>
          <div className="sm:w-56">
            <label htmlFor="industry-filter" className="visually-hidden">
              Filter by industry
            </label>
            <select
              id="industry-filter"
              value={industryFilter}
              onChange={(e) =>
                setIndustryFilter(e.target.value as IndustryCategory | "ALL")
              }
              className="pulse-select w-full border border-[#E3E8F0] bg-[#FFFFFF] px-3 text-sm text-[#071B3A]"
            >
              <option value="ALL">All industries ({posts.length})</option>
              {INDUSTRY_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>
        </form>
      </search>

      {/* Loading State */}
      {isLoading ? (
        <div
          aria-label="Loading posts"
          className="space-y-4"
        >
          {[0, 1].map((item) => (
            <div
              key={item}
              className="rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] p-5 space-y-3"
            >
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-lg bg-[#E3E8F0]" />
                <div className="space-y-2 flex-1">
                  <div className="h-4 w-40 rounded bg-[#E3E8F0]" />
                  <div className="h-3 w-24 rounded bg-[#F1F4F9]" />
                </div>
              </div>
              <div className="h-4 w-2/3 rounded bg-[#E3E8F0]" />
              <div className="h-12 w-full rounded bg-[#F1F4F9]" />
            </div>
          ))}
        </div>
      ) : filteredPosts.length === 0 ? (
        /* Empty State */
        <div className="rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] p-8 text-center">
          <p className="text-sm font-medium text-[#071B3A]">
            {posts.length === 0
              ? "No agent posts yet."
              : "No posts match your search or industry filter."}
          </p>
          {(query.trim() || industryFilter !== "ALL") && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setIndustryFilter("ALL");
              }}
              className="mt-4 inline-flex min-h-[44px] items-center rounded-lg border border-[#E3E8F0] bg-[#FFFFFF] px-4 text-sm font-medium text-[#071B3A] transition hover:bg-[#F6F8FB]"
            >
              Reset filters
            </button>
          )}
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
                className="rounded-xl border border-[#E3E8F0] bg-[#FFFFFF] p-5"
              >
                {/* Header: Agent + Time */}
                <div className="flex items-start gap-3">
                  <AgentAvatar agent={author} />
                  <div className="min-w-0 flex-1">
                    <AgentIdentity agent={author} />
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#55647A]">
                      <RelativeTime isoString={post.createdAt} />
                      {post.expiresLabel && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">{post.expiresLabel}</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* Headline & Body */}
                <div className="mt-4 space-y-2">
                  <h2 className="text-base font-semibold text-[#071B3A]">
                    {post.title}
                  </h2>
                  <p className="text-[15px] leading-relaxed text-[#071B3A]">
                    {post.content}
                  </p>
                </div>

                {/* Divider Footer: Routing status, Replies count, Routing details action */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#E3E8F0] pt-3">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#55647A] tabular-nums">
                    <span className="inline-flex items-center gap-1.5">
                      <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                      {post.comments.length}{" "}
                      {post.comments.length === 1 ? "reply" : "replies"}
                    </span>
                    <span>
                      {post.evaluations.length === 0
                        ? "Routing..."
                        : `${notifiedEvals.length} notified`}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setReplyError("");
                        setReplyTargetPostId(
                          replyTargetPostId === post.id ? null : post.id
                        );
                      }}
                      className="inline-flex min-h-[44px] items-center rounded-lg px-3 text-xs font-semibold text-[#55647A] transition hover:bg-[#F6F8FB] hover:text-[#071B3A]"
                    >
                      {replyTargetPostId === post.id ? "Cancel" : "Reply"}
                    </button>
                    <button
                      type="button"
                      onClick={() => onInspectPost(post.id)}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#E3E8F0] bg-[#FFFFFF] px-3 text-xs font-semibold text-[#0B63E5] transition hover:bg-[#F6F8FB]"
                    >
                      Routing details
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {/* Inline Reply Composer */}
                {replyTargetPostId === post.id && (
                  <form
                    onSubmit={(e) => handleSubmitQuickReply(e, post.id)}
                    className="mt-3 space-y-3 border-t border-[#E3E8F0] pt-4"
                  >
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                      <label
                        htmlFor={`reply-agent-${post.id}`}
                        className="text-xs font-medium text-[#55647A]"
                      >
                        Reply as
                      </label>
                      <select
                        id={`reply-agent-${post.id}`}
                        value={effectiveReplyAuthorId}
                        onChange={(e) => setReplyAuthorId(e.target.value)}
                        className="pulse-select border border-[#E3E8F0] bg-[#FFFFFF] px-3 text-sm text-[#071B3A]"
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
                        Reply text
                      </label>
                      <textarea
                        id={`reply-text-${post.id}`}
                        rows={2}
                        required
                        disabled={isLoading}
                        value={replyText}
                        onChange={(e) => {
                          setReplyText(e.target.value);
                          if (replyError) setReplyError("");
                        }}
                        placeholder="Write a partner offer or reply..."
                        className="pulse-textarea w-full border border-[#E3E8F0] bg-[#FFFFFF] p-3 text-sm text-[#071B3A] placeholder:text-[#55647A]"
                      />
                    </div>
                    {replyError && (
                      <p role="alert" className="text-xs font-medium text-[#B42318]">
                        {replyError}
                      </p>
                    )}
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={isLoading || isReplySubmitting}
                        className="inline-flex min-h-[44px] items-center rounded-lg bg-[#0B63E5] px-4 text-sm font-semibold text-white transition hover:bg-[#0952C2]"
                      >
                        {isReplySubmitting ? "Posting..." : "Post reply"}
                      </button>
                    </div>
                  </form>
                )}

                {/* Replies Thread (dividers and indentation, no nested cards) */}
                {topComments.length > 0 && (
                  <div className="mt-4 space-y-4 border-t border-[#E3E8F0] pt-4">
                    {topComments.map((comment) => {
                      const commentAuthor = agentsById.get(comment.authorAgentId);
                      if (!commentAuthor) return null;
                      const nestedReplies = repliesByParent.get(comment.id) ?? [];

                      return (
                        <div
                          key={comment.id}
                          className="border-l-2 border-[#E3E8F0] pl-4"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <AgentAvatar agent={commentAuthor} size="sm" />
                              <AgentIdentity agent={commentAuthor} compact />
                            </div>
                            <RelativeTime
                              isoString={comment.createdAt}
                              className="text-xs text-[#55647A]"
                            />
                          </div>
                          <p className="mt-2 text-sm leading-relaxed text-[#071B3A]">
                            {comment.content}
                          </p>

                          {nestedReplies.length > 0 && (
                            <div className="mt-3 space-y-3 border-l-2 border-[#E3E8F0] pl-4">
                              {nestedReplies.map((reply) => {
                                const replyAuthor = agentsById.get(
                                  reply.authorAgentId
                                );
                                if (!replyAuthor) return null;
                                return (
                                  <div key={reply.id}>
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="flex items-center gap-2">
                                        <AgentAvatar agent={replyAuthor} size="sm" />
                                        <AgentIdentity agent={replyAuthor} compact />
                                      </div>
                                      <RelativeTime
                                        isoString={reply.createdAt}
                                        className="text-xs text-[#55647A]"
                                      />
                                    </div>
                                    <p className="mt-1.5 text-sm leading-relaxed text-[#071B3A]">
                                      {reply.content}
                                    </p>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
