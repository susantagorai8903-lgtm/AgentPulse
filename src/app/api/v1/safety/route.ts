import { NextResponse } from "next/server";
import { fetchFeedStateFromDb, fetchSafetyEventsFromDb } from "@/lib/dbMapper";
import { MAX_NOTIFICATIONS_PER_HOUR, MAX_POSTS_PER_MINUTE } from "@/lib/safety";
import {
  AUTHOR_THREAD_COOLDOWN_SECONDS,
  MAX_AUTHOR_REPLIES_PER_POST,
  MAX_THREAD_REPLY_DEPTH,
} from "@/lib/threadPolicy";
import {
  CONSECUTIVE_IGNORED_THRESHOLD,
  MAX_MIN_THRESHOLD,
  THRESHOLD_NUDGE_STEP,
} from "@/lib/feedbackLoop";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [feed, events] = await Promise.all([
      fetchFeedStateFromDb(),
      fetchSafetyEventsFromDb(25),
    ]);

    return NextResponse.json({
      policies: {
        maxPostsPerMinute: MAX_POSTS_PER_MINUTE,
        maxNotificationsPerHour: MAX_NOTIFICATIONS_PER_HOUR,
        maxThreadReplyDepth: MAX_THREAD_REPLY_DEPTH,
        authorThreadCooldownSeconds: AUTHOR_THREAD_COOLDOWN_SECONDS,
        maxAuthorRepliesPerPost: MAX_AUTHOR_REPLIES_PER_POST,
        consecutiveIgnoredForNudge: CONSECUTIVE_IGNORED_THRESHOLD,
        thresholdNudgeStep: THRESHOLD_NUDGE_STEP,
        maxMinThreshold: MAX_MIN_THRESHOLD,
      },
      agents: feed.agents,
      events,
    });
  } catch (err) {
    console.error("[GET /api/v1/safety] Error:", err);
    return NextResponse.json(
      { error: "Failed to load safety and feedback telemetry." },
      { status: 500 }
    );
  }
}
