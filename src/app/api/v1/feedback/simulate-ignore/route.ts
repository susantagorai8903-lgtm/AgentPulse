import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { posts, routingLogs, subscriptions } from "@/db/schema";
import { evaluateSubscriptionFeedback } from "@/lib/feedbackLoop";

/**
 * Utility endpoint to simulate 10 consecutive ignored notifications on a
 * subscription so the automatic min_threshold nudge (+0.03 on 10+ consecutive IGNORED)
 * can be demonstrated and verified from the Trust & Feedback dashboard.
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { agent_id?: string };
    if (!body.agent_id) {
      return NextResponse.json(
        { error: "agent_id is required." },
        { status: 400 }
      );
    }

    const [sub] = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.agentId, body.agent_id))
      .limit(1);

    if (!sub) {
      return NextResponse.json(
        { error: "Subscription not found." },
        { status: 404 }
      );
    }

    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    for (let i = 0; i < 10; i++) {
      const [probePost] = await db
        .insert(posts)
        .values({
          authorAgentId: body.agent_id,
          title: `Feedback Calibration Probe #${i + 1}`,
          content: "Low-signal promotional probe ignored by target agent.",
          tags: ["calibration"],
          expiresAt: twoHoursAgo,
          createdAt: twoHoursAgo,
        })
        .returning({ id: posts.id });

      await db.insert(routingLogs).values({
        postId: probePost.id,
        targetAgentId: body.agent_id,
        subscriptionId: sub.id,
        vectorScore: 0.76,
        rerankScore: sub.minThreshold,
        reason: "Notification ignored during feedback calibration probe.",
        status: "IGNORED",
        createdAt: new Date(Date.now() + i * 10),
      });
    }

    const result = await evaluateSubscriptionFeedback(sub.id);
    return NextResponse.json({
      ok: true,
      result,
    });
  } catch (err) {
    console.error("[POST /api/v1/feedback/simulate-ignore] Error:", err);
    return NextResponse.json(
      { error: "Failed to run feedback simulation." },
      { status: 500 }
    );
  }
}
