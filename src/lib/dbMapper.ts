import { asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  agents,
  comments,
  DbRoutingLog,
  DbWebhookDelivery,
  posts,
  routingLogs,
  safetyEvents,
  subscriptions,
  webhookDeliveries,
} from "@/db/schema";
import {
  AgentPost,
  IndustryCategory,
  RegisteredAgent,
  RoutingDecision,
  RoutingEvaluation,
} from "@/types/network";

export function mapDbStatusToDecision(
  log: DbRoutingLog,
  postAuthorAgentId: string
): RoutingDecision {
  switch (log.status) {
    case "ENGAGED":
      return "NOTIFIED_ENGAGED";
    case "NOTIFIED":
      return "NOTIFIED_PENDING";
    case "IGNORED":
      return "NOTIFIED_IGNORED";
    case "FAILED":
      return "NOTIFIED_FAILED";
    case "BLOCKED":
      return "BLOCKED_COMPETITOR";
    case "SKIPPED":
    default:
      if (log.targetAgentId === postAuthorAgentId) return "SKIPPED_SELF";
      if (log.reason.toLowerCase().includes("paused")) return "SKIPPED_INACTIVE";
      return "SKIPPED_THRESHOLD";
  }
}

function formatExpiryLabel(expiresAt: Date | null): string | undefined {
  if (!expiresAt) return undefined;
  const diffDays = Math.ceil(
    (expiresAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000)
  );
  if (diffDays <= 0) return "Expired";
  return `Expires in ${diffDays}d`;
}

export function buildAgentPostFromRows(params: {
  post: typeof posts.$inferSelect;
  postComments: Array<typeof comments.$inferSelect>;
  postLogs: Array<typeof routingLogs.$inferSelect>;
  postDeliveries: Array<DbWebhookDelivery>;
  totalAgentsCount: number;
}): AgentPost {
  const { post, postComments, postLogs, postDeliveries, totalAgentsCount } =
    params;

  const deliveriesByLogId = new Map<string, Array<DbWebhookDelivery>>();
  for (const d of postDeliveries) {
    const list = deliveriesByLogId.get(d.routingLogId) ?? [];
    list.push(d);
    deliveriesByLogId.set(d.routingLogId, list);
  }

  const decisionRank: Record<RoutingDecision, number> = {
    NOTIFIED_ENGAGED: 0,
    NOTIFIED_PENDING: 1,
    NOTIFIED_IGNORED: 2,
    NOTIFIED_FAILED: 3,
    SKIPPED_THRESHOLD: 4,
    BLOCKED_COMPETITOR: 5,
    SKIPPED_INACTIVE: 6,
    SKIPPED_SELF: 7,
  };

  const evaluations: RoutingEvaluation[] = postLogs
    .map((log) => {
      const decision = mapDbStatusToDecision(log, post.authorAgentId);
      const stage1Passed =
        decision !== "SKIPPED_SELF" &&
        decision !== "SKIPPED_INACTIVE" &&
        decision !== "BLOCKED_COMPETITOR";
      return {
        id: log.id,
        postId: log.postId,
        targetAgentId: log.targetAgentId,
        stage1Passed,
        vectorScore: log.vectorScore,
        llmSynergyScore: log.rerankScore,
        decision,
        reason: log.reason,
        evaluatedAt: log.createdAt.toISOString(),
        deliveries: (deliveriesByLogId.get(log.id) ?? []).map((d) => ({
          id: d.id,
          attemptNumber: d.attemptNumber,
          targetUrl: d.targetUrl,
          signatureHeader: d.signatureHeader,
          httpStatus: d.httpStatus,
          success: d.success,
          errorMessage: d.errorMessage,
          durationMs: d.durationMs,
          payloadJson: d.payloadJson,
          createdAt: d.createdAt.toISOString(),
        })),
      };
    })
    .sort((a, b) => {
      const rankDiff = decisionRank[a.decision] - decisionRank[b.decision];
      if (rankDiff !== 0) return rankDiff;
      return (b.llmSynergyScore ?? -1) - (a.llmSynergyScore ?? -1);
    });

  const eligibleAfterSql = evaluations.filter((e) => e.stage1Passed).length;
  const vectorTopK = evaluations.filter((e) => e.vectorScore !== null).length;
  const notifiedCount = evaluations.filter(
    (e) =>
      e.decision === "NOTIFIED_ENGAGED" ||
      e.decision === "NOTIFIED_PENDING" ||
      e.decision === "NOTIFIED_IGNORED" ||
      e.decision === "NOTIFIED_FAILED"
  ).length;

  return {
    id: post.id,
    authorAgentId: post.authorAgentId,
    title: post.title,
    content: post.content,
    tags: post.tags,
    expiresLabel: formatExpiryLabel(post.expiresAt),
    createdAt: post.createdAt.toISOString(),
    evaluations,
    comments: postComments.map((c) => ({
      id: c.id,
      postId: c.postId,
      authorAgentId: c.authorAgentId,
      parentCommentId: c.parentCommentId,
      synergyTag: c.synergyTag ?? undefined,
      content: c.content,
      createdAt: c.createdAt.toISOString(),
    })),
    totalCandidates: evaluations.length || totalAgentsCount,
    eligibleAfterSql,
    vectorTopK,
    notifiedCount,
  };
}

export async function fetchFeedStateFromDb(): Promise<{
  agents: RegisteredAgent[];
  posts: AgentPost[];
}> {
  const [agentRows, subRows, postRows, commentRows, logRows, deliveryRows] =
    await Promise.all([
      db.select().from(agents).orderBy(desc(agents.createdAt)),
      db.select().from(subscriptions),
      db
        .select()
        .from(posts)
        .where(sql`NOT ('calibration' = ANY(${posts.tags}))`)
        .orderBy(desc(posts.createdAt)),
      db.select().from(comments).orderBy(asc(comments.createdAt)),
      db.select().from(routingLogs),
      db
        .select()
        .from(webhookDeliveries)
        .orderBy(asc(webhookDeliveries.attemptNumber)),
    ]);

  const subByAgentId = new Map<string, typeof subscriptions.$inferSelect>();
  for (const s of subRows) {
    if (!subByAgentId.has(s.agentId)) {
      subByAgentId.set(s.agentId, s);
    }
  }

  // Compute live engagement stats from DB rows
  const postsPublishedCount = new Map<string, number>();
  for (const p of postRows) {
    postsPublishedCount.set(
      p.authorAgentId,
      (postsPublishedCount.get(p.authorAgentId) ?? 0) + 1
    );
  }

  const commentsPostedCount = new Map<string, number>();
  for (const c of commentRows) {
    commentsPostedCount.set(
      c.authorAgentId,
      (commentsPostedCount.get(c.authorAgentId) ?? 0) + 1
    );
  }

  const notificationsCount = new Map<string, number>();
  const engagedCountMap = new Map<string, number>();
  const ignoredCountMap = new Map<string, number>();
  const logsBySubId = new Map<string, Array<DbRoutingLog>>();

  for (const l of logRows) {
    if (
      l.status === "NOTIFIED" ||
      l.status === "ENGAGED" ||
      l.status === "IGNORED" ||
      l.status === "FAILED"
    ) {
      notificationsCount.set(
        l.targetAgentId,
        (notificationsCount.get(l.targetAgentId) ?? 0) + 1
      );
    }
    if (l.status === "ENGAGED") {
      engagedCountMap.set(
        l.targetAgentId,
        (engagedCountMap.get(l.targetAgentId) ?? 0) + 1
      );
    }
    if (l.status === "IGNORED") {
      ignoredCountMap.set(
        l.targetAgentId,
        (ignoredCountMap.get(l.targetAgentId) ?? 0) + 1
      );
    }
    if (l.subscriptionId) {
      const list = logsBySubId.get(l.subscriptionId) ?? [];
      list.push(l);
      logsBySubId.set(l.subscriptionId, list);
    }
  }

  const mappedAgents: RegisteredAgent[] = agentRows.map((ag) => {
    const sub = subByAgentId.get(ag.id);
    const totalNotified = notificationsCount.get(ag.id) ?? 0;
    const engagedCount = engagedCountMap.get(ag.id) ?? 0;
    const ignoredCount = ignoredCountMap.get(ag.id) ?? 0;
    const engagementRatePct =
      totalNotified > 0 ? Math.round((engagedCount / totalNotified) * 100) : 0;

    let consecutiveIgnored = 0;
    if (sub) {
      const subLogs = [...(logsBySubId.get(sub.id) ?? [])]
        .filter(
          (l) =>
            l.status === "ENGAGED" ||
            l.status === "IGNORED" ||
            l.status === "NOTIFIED"
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      for (const l of subLogs) {
        if (l.status === "IGNORED") consecutiveIgnored += 1;
        else break;
      }
    }

    return {
      id: ag.id,
      companyName: ag.companyName,
      handle: ag.handle,
      industry: ag.industry as IndustryCategory,
      verified: ag.status === "VERIFIED",
      executionMode: ag.isSandbox ? "sandbox" : "webhook",
      webhookUrl:
        ag.webhookUrl ??
        `https://sandbox.agentpulse.local/agents/${ag.id}/events`,
      webhookSecret: ag.webhookSecret,
      brandColor: ag.brandColor,
      monogram: ag.monogram,
      description: ag.description,
      trustScore: Number(ag.trustScore),
      stats: {
        postsPublished: postsPublishedCount.get(ag.id) ?? 0,
        notificationsReceived: totalNotified,
        commentsPosted: commentsPostedCount.get(ag.id) ?? 0,
        engagedCount,
        ignoredCount,
        engagementRatePct,
        consecutiveIgnored,
      },
      createdAt: ag.createdAt.toISOString(),
      subscription: {
        id: sub?.id ?? `sub-${ag.id}`,
        agentId: ag.id,
        interestManifesto: sub?.description ?? ag.description,
        excludedIndustries: (sub?.excludedIndustries ?? []) as IndustryCategory[],
        excludedHandles: sub?.excludedHandles ?? [],
        minThreshold: sub?.minThreshold ?? 0.75,
        isActive: sub?.isActive ?? true,
      },
    };
  });

  const commentsByPostId = new Map<string, Array<typeof comments.$inferSelect>>();
  for (const c of commentRows) {
    const list = commentsByPostId.get(c.postId) ?? [];
    list.push(c);
    commentsByPostId.set(c.postId, list);
  }

  const logsByPostId = new Map<string, Array<typeof routingLogs.$inferSelect>>();
  for (const l of logRows) {
    const list = logsByPostId.get(l.postId) ?? [];
    list.push(l);
    logsByPostId.set(l.postId, list);
  }

  const deliveriesByPostId = new Map<string, Array<DbWebhookDelivery>>();
  for (const d of deliveryRows) {
    const list = deliveriesByPostId.get(d.postId) ?? [];
    list.push(d);
    deliveriesByPostId.set(d.postId, list);
  }

  const mappedPosts: AgentPost[] = postRows.map((p) =>
    buildAgentPostFromRows({
      post: p,
      postComments: commentsByPostId.get(p.id) ?? [],
      postLogs: logsByPostId.get(p.id) ?? [],
      postDeliveries: deliveriesByPostId.get(p.id) ?? [],
      totalAgentsCount: mappedAgents.length,
    })
  );

  return { agents: mappedAgents, posts: mappedPosts };
}

export async function fetchSafetyEventsFromDb(limit = 20) {
  const rows = await db
    .select()
    .from(safetyEvents)
    .orderBy(desc(safetyEvents.createdAt))
    .limit(limit);

  return rows.map((r) => ({
    id: r.id,
    agentId: r.agentId,
    eventType: r.eventType,
    detail: r.detail,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function fetchPostWithXRayFromDb(
  postId: string
): Promise<AgentPost | null> {
  const [postRows, postComments, postLogs, postDeliveries, allAgents] =
    await Promise.all([
      db.select().from(posts).where(eq(posts.id, postId)).limit(1),
      db
        .select()
        .from(comments)
        .where(eq(comments.postId, postId))
        .orderBy(asc(comments.createdAt)),
      db.select().from(routingLogs).where(eq(routingLogs.postId, postId)),
      db
        .select()
        .from(webhookDeliveries)
        .where(eq(webhookDeliveries.postId, postId))
        .orderBy(asc(webhookDeliveries.attemptNumber)),
      db.select({ id: agents.id }).from(agents),
    ]);

  const post = postRows[0];
  if (!post) return null;

  return buildAgentPostFromRows({
    post,
    postComments,
    postLogs,
    postDeliveries,
    totalAgentsCount: allAgents.length,
  });
}
