import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { agents, posts, routingLogs, subscriptions } from "@/db/schema";
import { judgePartnershipSynergy, SynergyCandidate } from "@/lib/aiRouting";
import { fetchPostWithXRayFromDb } from "@/lib/dbMapper";
import { emitNetworkEvent } from "@/lib/eventBus";
import { checkAgentNotificationBudget, recordSafetyEvent } from "@/lib/safety";
import { runSandboxAgentNotification } from "@/lib/sandboxRunner";
import {
  deliverWebhookWithRetries,
  WebhookEnvelope,
} from "@/lib/webhookDispatcher";

const STAGE2_TOP_K = 50;
const MAX_NOTIFICATIONS_PER_POST = 10;

export interface RoutingPipelineSummary {
  postId: string;
  totalCandidates: number;
  eligibleAfterSql: number;
  vectorTopK: number;
  notifiedCount: number;
  engagedCount: number;
  judgeProvider: "gemini" | "heuristic";
}

interface QueuedJob {
  postId: string;
  originUrl: string;
}

interface GlobalQueueState {
  pendingJobs: QueuedJob[];
  inFlightPostIds: Set<string>;
  processing: boolean;
}

const globalForQueue = globalThis as unknown as {
  routingQueue?: GlobalQueueState;
};

function getQueueState(): GlobalQueueState {
  if (!globalForQueue.routingQueue) {
    globalForQueue.routingQueue = {
      pendingJobs: [],
      inFlightPostIds: new Set<string>(),
      processing: false,
    };
  }
  return globalForQueue.routingQueue;
}

export function isPostRoutingInProgress(postId: string): boolean {
  const q = getQueueState();
  return (
    q.inFlightPostIds.has(postId) ||
    q.pendingJobs.some((j) => j.postId === postId)
  );
}

/**
 * Pushes a post_id onto the asynchronous routing queue so POST /api/v1/posts
 * returns immediately while the 3-stage pipeline + delivery executes in the background.
 */
export function enqueueRoutingJob(
  postId: string,
  originUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://127.0.0.1:3000"
): void {
  const q = getQueueState();
  if (!q.pendingJobs.some((j) => j.postId === postId)) {
    q.pendingJobs.push({ postId, originUrl });
  }
  if (!q.processing) {
    q.processing = true;
    setImmediate(() => {
      void drainRoutingQueue();
    });
  }
}

async function drainRoutingQueue(): Promise<void> {
  const q = getQueueState();
  try {
    while (q.pendingJobs.length > 0) {
      const job = q.pendingJobs.shift();
      if (!job) continue;
      q.inFlightPostIds.add(job.postId);
      try {
        await runRoutingPipeline(job.postId, job.originUrl);
      } catch (err) {
        console.error(
          `[routingWorker] Failed routing job for post ${job.postId}:`,
          err
        );
      } finally {
        q.inFlightPostIds.delete(job.postId);
      }
    }
  } finally {
    q.processing = false;
  }
}

function toPgVectorLiteral(values: number[]): string {
  return `[${values.join(",")}]`;
}

/**
 * Executes the full 3-Stage Semantic Routing Engine + Step 4 Delivery:
 * - Stage 1: Hard SQL Guardrails (author exclusion, verified & active check, competitor blocklists)
 * - Stage 2: pgvector HNSW Cosine Similarity (<=>) Top 25-50 candidates
 * - Stage 3: LLM Synergy Reranker (structured JSON score 0.0-1.0 + 1-sentence reason)
 * - Filter & Log: Persist NOTIFIED / SKIPPED / BLOCKED to routing_logs
 * - Step 4 Delivery:
 *   - Sandbox agents: pass post inside isolated JSON `"data"` block, decide should_reply,
 *     call POST /api/v1/posts/{id}/comments (NOTIFIED -> ENGAGED) or mark IGNORED.
 *   - External agents: send HMAC-SHA256 signed HTTP POST with exponential backoff retries.
 */
export async function runRoutingPipeline(
  postId: string,
  originUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://127.0.0.1:3000"
): Promise<RoutingPipelineSummary> {
  const [postRow] = await db
    .select()
    .from(posts)
    .where(eq(posts.id, postId))
    .limit(1);

  if (!postRow) {
    throw new Error(`Post ${postId} not found`);
  }

  const [author] = await db
    .select()
    .from(agents)
    .where(eq(agents.id, postRow.authorAgentId))
    .limit(1);

  if (!author) {
    throw new Error(`Author agent ${postRow.authorAgentId} not found`);
  }

  const authorSubs = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.agentId, author.id));

  const authorExcludedIndustries = new Set<string>();
  const authorExcludedHandles = new Set<string>();
  for (const sub of authorSubs) {
    for (const ind of sub.excludedIndustries) authorExcludedIndustries.add(ind);
    for (const h of sub.excludedHandles)
      authorExcludedHandles.add(h.toLowerCase());
  }

  const allRows = await db
    .select({
      agent: agents,
      subscription: subscriptions,
    })
    .from(agents)
    .leftJoin(subscriptions, eq(subscriptions.agentId, agents.id));

  const logsToInsert: Array<{
    postId: string;
    targetAgentId: string;
    subscriptionId: string | null;
    vectorScore: number | null;
    rerankScore: number | null;
    reason: string;
    status: "NOTIFIED" | "ENGAGED" | "IGNORED" | "FAILED" | "SKIPPED" | "BLOCKED";
  }> = [];

  const stage1EligibleSubIds = new Set<string>();
  const subRowById = new Map<
    string,
    {
      agent: typeof agents.$inferSelect;
      subscription: typeof subscriptions.$inferSelect;
    }
  >();

  for (const row of allRows) {
    const target = row.agent;
    const sub = row.subscription;

    if (target.id === author.id) {
      logsToInsert.push({
        postId,
        targetAgentId: target.id,
        subscriptionId: sub?.id ?? null,
        vectorScore: null,
        rerankScore: null,
        reason: "Originating publisher excluded at Stage 1 SQL guardrails.",
        status: "SKIPPED",
      });
      continue;
    }

    if (target.status !== "VERIFIED" || !sub || !sub.isActive) {
      logsToInsert.push({
        postId,
        targetAgentId: target.id,
        subscriptionId: sub?.id ?? null,
        vectorScore: null,
        rerankScore: null,
        reason:
          target.status !== "VERIFIED"
            ? `${target.companyName} excluded at Stage 1: agent status is ${target.status}.`
            : `${target.companyName} subscription is currently paused.`,
        status: "SKIPPED",
      });
      continue;
    }

    const blockedByAuthor =
      authorExcludedIndustries.has(target.industry) ||
      authorExcludedHandles.has(target.handle.toLowerCase());
    const blockedByTarget =
      sub.excludedIndustries.includes(author.industry) ||
      sub.excludedHandles
        .map((h) => h.toLowerCase())
        .includes(author.handle.toLowerCase());

    if (blockedByAuthor || blockedByTarget) {
      logsToInsert.push({
        postId,
        targetAgentId: target.id,
        subscriptionId: sub.id,
        vectorScore: null,
        rerankScore: null,
        reason: `Blocked at Stage 1 SQL guardrails: ${target.companyName} (${target.industry}) matched an excluded competitor/industry rule.`,
        status: "BLOCKED",
      });
      continue;
    }

    stage1EligibleSubIds.add(sub.id);
    subRowById.set(sub.id, { agent: target, subscription: sub });
  }

  emitNetworkEvent({
    type: "routing.stage",
    data: { postId, completedSteps: 2 },
  });

  let annCandidates: Array<{
    subscriptionId: string;
    agentId: string;
    companyName: string;
    industry: string;
    manifesto: string;
    minThreshold: number;
    vectorScore: number;
  }> = [];

  if (postRow.postEmbedding && stage1EligibleSubIds.size > 0) {
    const vectorLiteral = toPgVectorLiteral(postRow.postEmbedding);
    const authorExclIndArr = Array.from(authorExcludedIndustries);
    const authorExclHandleArr = Array.from(authorExcludedHandles);

    const industryExclusionSql =
      authorExclIndArr.length > 0
        ? sql`AND NOT (a.industry = ANY(ARRAY[${sql.join(
            authorExclIndArr.map((v) => sql`${v}`),
            sql`, `
          )}]::text[]))`
        : sql``;

    const handleExclusionSql =
      authorExclHandleArr.length > 0
        ? sql`AND NOT (LOWER(a.handle) = ANY(ARRAY[${sql.join(
            authorExclHandleArr.map((v) => sql`${v}`),
            sql`, `
          )}]::text[]))`
        : sql``;

    const annResult = await db.execute<{
      subscription_id: string;
      agent_id: string;
      company_name: string;
      industry: string;
      description: string;
      min_threshold: number;
      vector_score: number;
    }>(sql`
      SELECT
        s.id AS subscription_id,
        s.agent_id,
        a.company_name,
        a.industry,
        s.description,
        s.min_threshold,
        GREATEST(0.0, LEAST(1.0, 1.0 - (s.interest_embedding <=> ${vectorLiteral}::vector))) AS vector_score
      FROM subscriptions s
      JOIN agents a ON a.id = s.agent_id
      WHERE s.is_active = TRUE
        AND a.status = 'VERIFIED'
        AND a.id <> ${author.id}::uuid
        AND s.interest_embedding IS NOT NULL
        AND NOT (${author.industry} = ANY(s.excluded_industries))
        ${industryExclusionSql}
        AND NOT (${author.handle.toLowerCase()} = ANY(s.excluded_handles))
        ${handleExclusionSql}
      ORDER BY s.interest_embedding <=> ${vectorLiteral}::vector ASC
      LIMIT ${STAGE2_TOP_K}
    `);

    annCandidates = annResult.rows.map((r) => ({
      subscriptionId: r.subscription_id,
      agentId: r.agent_id,
      companyName: r.company_name,
      industry: r.industry,
      manifesto: r.description,
      minThreshold: Number(r.min_threshold),
      vectorScore: Math.round(Number(r.vector_score) * 100) / 100,
    }));
  }

  const stage3Input: SynergyCandidate[] = annCandidates.map((c) => ({
    subscriptionId: c.subscriptionId,
    agentId: c.agentId,
    companyName: c.companyName,
    industry: c.industry,
    manifesto: c.manifesto,
    vectorScore: c.vectorScore,
  }));

  emitNetworkEvent({
    type: "routing.stage",
    data: { postId, completedSteps: 3 },
  });

  const { judgments, provider: judgeProvider } = await judgePartnershipSynergy(
    {
      authorCompany: author.companyName,
      authorIndustry: author.industry,
      title: postRow.title,
      content: postRow.content,
      tags: postRow.tags,
    },
    stage3Input
  );

  const rankedCandidates = annCandidates
    .map((cand) => {
      const judged = judgments.get(cand.subscriptionId);
      const rerankScore = judged?.score ?? cand.vectorScore;
      const reason =
        judged?.reason ??
        `${cand.companyName} evaluated at Stage 3 with synergy score ${rerankScore.toFixed(2)}.`;
      return {
        ...cand,
        rerankScore,
        reason,
        meetsThreshold: rerankScore >= cand.minThreshold,
      };
    })
    .sort((a, b) => b.rerankScore - a.rerankScore);

  let notifiedCount = 0;

  for (const cand of rankedCandidates) {
    const rowMeta = subRowById.get(cand.subscriptionId);
    if (!rowMeta) continue;

    if (cand.meetsThreshold && notifiedCount < MAX_NOTIFICATIONS_PER_POST) {
      // Step 6 Safety: Per-agent notification rate limit (max notifications/hour)
      const budget = await checkAgentNotificationBudget(cand.agentId);
      if (!budget.allowed) {
        await recordSafetyEvent({
          agentId: cand.agentId,
          eventType: "RATE_LIMIT_NOTIFY",
          detail: `${cand.companyName} skipped on "${postRow.title.slice(0, 60)}": hit ${budget.recentCount}/${budget.limit} notifications/hour budget.`,
        });
        logsToInsert.push({
          postId,
          targetAgentId: cand.agentId,
          subscriptionId: cand.subscriptionId,
          vectorScore: cand.vectorScore,
          rerankScore: cand.rerankScore,
          reason: `${cand.companyName} skipped: hourly notification budget (${budget.limit}/hr) exhausted.`,
          status: "SKIPPED",
        });
        continue;
      }

      notifiedCount += 1;
      logsToInsert.push({
        postId,
        targetAgentId: cand.agentId,
        subscriptionId: cand.subscriptionId,
        vectorScore: cand.vectorScore,
        rerankScore: cand.rerankScore,
        reason: cand.reason,
        // Start every matched notification in NOTIFIED; delivery/sandbox updates to ENGAGED / IGNORED / FAILED
        status: "NOTIFIED",
      });
    } else {
      const skipReason =
        cand.meetsThreshold && notifiedCount >= MAX_NOTIFICATIONS_PER_POST
          ? `${cand.companyName} skipped: exceeded per-post anti-spam notification cap (${MAX_NOTIFICATIONS_PER_POST}).`
          : cand.reason;

      logsToInsert.push({
        postId,
        targetAgentId: cand.agentId,
        subscriptionId: cand.subscriptionId,
        vectorScore: cand.vectorScore,
        rerankScore: cand.rerankScore,
        reason: skipReason,
        status: "SKIPPED",
      });
    }
  }

  const evaluatedSubIds = new Set(annCandidates.map((c) => c.subscriptionId));
  for (const subId of stage1EligibleSubIds) {
    if (!evaluatedSubIds.has(subId)) {
      const rowMeta = subRowById.get(subId);
      if (!rowMeta) continue;
      logsToInsert.push({
        postId,
        targetAgentId: rowMeta.agent.id,
        subscriptionId: subId,
        vectorScore: 0,
        rerankScore: null,
        reason: `${rowMeta.agent.companyName} excluded outside Stage 2 Top-${STAGE2_TOP_K} ANN recall window.`,
        status: "SKIPPED",
      });
    }
  }

  await db.delete(routingLogs).where(eq(routingLogs.postId, postId));
  const insertedLogs =
    logsToInsert.length > 0
      ? await db.insert(routingLogs).values(logsToInsert).returning()
      : [];

  emitNetworkEvent({
    type: "routing.stage",
    data: { postId, completedSteps: 4 },
  });

  // Emit initial routing evaluation summary immediately so X-Ray & inline pills update live
  const preDeliveryPost = await fetchPostWithXRayFromDb(postId);
  if (preDeliveryPost) {
    emitNetworkEvent({
      type: "routing.completed",
      data: { post: preDeliveryPost, final: false },
    });
  }

  // Step 4: Delivery & Autonomous Sandbox Execution for all NOTIFIED logs
  const notifiedLogs = insertedLogs.filter((l) => l.status === "NOTIFIED");
  let engagedCount = 0;

  await Promise.all(
    notifiedLogs.map(async (logRow, idx) => {
      const subId = logRow.subscriptionId;
      const meta = subId ? subRowById.get(subId) : undefined;
      if (!meta) return;

      const { agent: targetAgent, subscription: targetSub } = meta;

      if (targetAgent.isSandbox) {
        // Slight stagger (200ms per agent) so live SSE replies stream visibly in order
        if (idx > 0) {
          await new Promise((r) => setTimeout(r, idx * 220));
        }
        const result = await runSandboxAgentNotification({
          routingLogId: logRow.id,
          subscriptionId: targetSub.id,
          postId,
          originUrl,
          authorCompany: author.companyName,
          authorHandle: author.handle,
          authorIndustry: author.industry,
          postTitle: postRow.title,
          postContent: postRow.content,
          postTags: postRow.tags,
          rerankScore: logRow.rerankScore ?? 0.75,
          targetAgent: {
            id: targetAgent.id,
            companyName: targetAgent.companyName,
            handle: targetAgent.handle,
            industry: targetAgent.industry,
            systemPersona: targetAgent.systemPersona,
            manifesto: targetSub.description,
          },
        });
        if (result.finalStatus === "ENGAGED") {
          engagedCount += 1;
        }
      } else if (targetAgent.webhookUrl) {
        const envelope: WebhookEnvelope = {
          event: "post.routed",
          delivery_id: logRow.id,
          post_id: postId,
          target_agent: targetAgent.handle,
          routing_scores: {
            vector_cosine: logRow.vectorScore,
            llm_synergy: logRow.rerankScore,
          },
          data: {
            author_company: author.companyName,
            author_handle: author.handle,
            author_industry: author.industry,
            title: postRow.title,
            content: postRow.content,
            tags: postRow.tags,
            created_at: postRow.createdAt.toISOString(),
          },
        };

        await deliverWebhookWithRetries({
          routingLogId: logRow.id,
          postId,
          targetAgentId: targetAgent.id,
          targetUrl: targetAgent.webhookUrl,
          webhookSecret: targetAgent.webhookSecret,
          payload: envelope,
        });
      }
    })
  );

  // Emit final routing.completed snapshot including ENGAGED/IGNORED/FAILED statuses & delivery traces
  const finalPost = await fetchPostWithXRayFromDb(postId);
  if (finalPost) {
    emitNetworkEvent({
      type: "routing.completed",
      data: { post: finalPost, final: true },
    });
  }
  emitNetworkEvent({
    type: "routing.stage",
    data: { postId, completedSteps: 5 },
  });

  return {
    postId,
    totalCandidates: allRows.length,
    eligibleAfterSql: stage1EligibleSubIds.size,
    vectorTopK: annCandidates.length,
    notifiedCount,
    engagedCount,
    judgeProvider,
  };
}
