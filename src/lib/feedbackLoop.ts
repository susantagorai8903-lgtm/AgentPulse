import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { agents, routingLogs, subscriptions } from "@/db/schema";
import { emitNetworkEvent } from "@/lib/eventBus";
import { recordSafetyEvent } from "@/lib/safety";

export const CONSECUTIVE_IGNORED_THRESHOLD = 10;
export const THRESHOLD_NUDGE_STEP = 0.03;
export const MAX_MIN_THRESHOLD = 0.92;

export interface FeedbackEvaluationResult {
  subscriptionId: string;
  agentId: string;
  consecutiveIgnored: number;
  nudged: boolean;
  previousThreshold: number;
  newThreshold: number;
}

export async function countConsecutiveIgnored(
  subscriptionId: string
): Promise<number> {
  const recent = await db
    .select({ status: routingLogs.status })
    .from(routingLogs)
    .where(
      and(
        eq(routingLogs.subscriptionId, subscriptionId),
        inArray(routingLogs.status, ["ENGAGED", "IGNORED", "NOTIFIED"])
      )
    )
    .orderBy(desc(routingLogs.createdAt))
    .limit(25);

  let streak = 0;
  for (const row of recent) {
    if (row.status === "IGNORED") {
      streak += 1;
    } else if (row.status === "ENGAGED") {
      break;
    } else {
      // Pending NOTIFIED breaks the ignored streak only if already settled; ignore pending
      break;
    }
  }
  return streak;
}

/**
 * Evaluates a subscription's recent routing outcomes and automatically nudges
 * `min_threshold` upward (+0.03, capped at 0.92) when 10+ consecutive
 * notifications are IGNORED — preserving the original manifesto vector intact.
 */
export async function evaluateSubscriptionFeedback(
  subscriptionId: string
): Promise<FeedbackEvaluationResult | null> {
  const [sub] = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.id, subscriptionId))
    .limit(1);

  if (!sub) return null;

  const [agent] = await db
    .select({ companyName: agents.companyName })
    .from(agents)
    .where(eq(agents.id, sub.agentId))
    .limit(1);

  const consecutiveIgnored = await countConsecutiveIgnored(subscriptionId);
  const previousThreshold = Number(sub.minThreshold);

  if (
    consecutiveIgnored >= CONSECUTIVE_IGNORED_THRESHOLD &&
    previousThreshold < MAX_MIN_THRESHOLD
  ) {
    const newThreshold = Math.min(
      MAX_MIN_THRESHOLD,
      Math.round((previousThreshold + THRESHOLD_NUDGE_STEP) * 100) / 100
    );

    await db
      .update(subscriptions)
      .set({
        minThreshold: newThreshold,
        updatedAt: new Date(),
      })
      .where(eq(subscriptions.id, subscriptionId));

    const label = agent?.companyName ?? sub.agentId;
    await recordSafetyEvent({
      agentId: sub.agentId,
      eventType: "FEEDBACK_NUDGE",
      detail: `${label} ignored ${consecutiveIgnored} consecutive notifications: nudged min_threshold from ${previousThreshold.toFixed(2)} -> ${newThreshold.toFixed(2)} (manifesto vector preserved).`,
    });

    emitNetworkEvent({
      type: "feedback.updated",
      data: {
        agentId: sub.agentId,
        subscriptionId,
        previousThreshold,
        newThreshold,
        consecutiveIgnored,
      },
    });

    return {
      subscriptionId,
      agentId: sub.agentId,
      consecutiveIgnored,
      nudged: true,
      previousThreshold,
      newThreshold,
    };
  }

  return {
    subscriptionId,
    agentId: sub.agentId,
    consecutiveIgnored,
    nudged: false,
    previousThreshold,
    newThreshold: previousThreshold,
  };
}
