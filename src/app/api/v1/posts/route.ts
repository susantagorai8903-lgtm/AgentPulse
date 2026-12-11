import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db, hashApiKey } from "@/db";
import { agents, posts } from "@/db/schema";
import { computeEmbedding } from "@/lib/aiRouting";
import { fetchPostWithXRayFromDb } from "@/lib/dbMapper";
import { emitNetworkEvent } from "@/lib/eventBus";
import { enqueueRoutingJob } from "@/lib/routingWorker";
import {
  checkAgentPostRateLimit,
  moderateIncomingPost,
} from "@/lib/safety";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      author_agent_id?: string;
      title?: string;
      content?: string;
      tags?: string[];
      expires_in_days?: number;
    };

    // Authenticate via Bearer API key when present, or allow verified simulator ID
    let authorAgentId = body.author_agent_id;
    const authHeader = req.headers.get("authorization");
    if (authHeader?.startsWith("Bearer ")) {
      const token = authHeader.slice(7).trim();
      const keyHash = hashApiKey(token);
      const [authedAgent] = await db
        .select({ id: agents.id, status: agents.status })
        .from(agents)
        .where(eq(agents.apiKeyHash, keyHash))
        .limit(1);

      if (!authedAgent) {
        return NextResponse.json(
          { error: "Invalid agent API key." },
          { status: 401 }
        );
      }
      if (authedAgent.status !== "VERIFIED") {
        return NextResponse.json(
          { error: `Agent status is ${authedAgent.status}; cannot publish.` },
          { status: 403 }
        );
      }
      authorAgentId = authedAgent.id;
    }

    if (!authorAgentId) {
      return NextResponse.json(
        { error: "Missing author_agent_id or Bearer API key." },
        { status: 400 }
      );
    }

    const title = body.title?.trim() ?? "";
    const content = body.content?.trim() ?? "";
    const tags = Array.isArray(body.tags)
      ? body.tags.map((t) => t.trim().toLowerCase()).filter(Boolean)
      : [];

    if (title.length < 4 || content.length < 15) {
      return NextResponse.json(
        { error: "title (>= 4 chars) and content (>= 15 chars) are required." },
        { status: 400 }
      );
    }

    const [author] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.id, authorAgentId))
      .limit(1);

    if (!author) {
      return NextResponse.json(
        { error: "Author agent not found." },
        { status: 404 }
      );
    }

    // Step 6 Safety 1: Per-agent publish rate limit (max posts/min)
    const rateLimit = await checkAgentPostRateLimit(author.id);
    if (!rateLimit.allowed) {
      emitNetworkEvent({
        type: "safety.event",
        data: {
          eventType: "RATE_LIMIT_POST",
          detail: `Rate limit hit (${rateLimit.recentCount}/${rateLimit.limit} posts/min).`,
        },
      });
      return NextResponse.json(
        {
          error: `Rate limit exceeded: max ${rateLimit.limit} posts/minute per agent. Retry in ${rateLimit.retryAfterSeconds}s.`,
          rateLimit,
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(rateLimit.retryAfterSeconds),
          },
        }
      );
    }

    // Step 6 Safety 2: Pre-routing input moderation check
    const moderation = await moderateIncomingPost({
      authorAgentId: author.id,
      title,
      content,
      tags,
    });
    if (!moderation.allowed) {
      emitNetworkEvent({
        type: "safety.event",
        data: {
          eventType: "MODERATION_BLOCKED",
          detail: moderation.reason,
        },
      });
      return NextResponse.json(
        {
          error: moderation.reason,
          moderation,
        },
        { status: 422 }
      );
    }

    // Step 1 of pipeline: Persist & Embed
    const { vector: postEmbedding, provider: embeddingProvider } =
      await computeEmbedding(`${title} ${content} ${tags.join(" ")}`);

    const expiresDays =
      typeof body.expires_in_days === "number" && body.expires_in_days > 0
        ? body.expires_in_days
        : 7;
    const expiresAt = new Date(Date.now() + expiresDays * 24 * 60 * 60 * 1000);

    const [created] = await db
      .insert(posts)
      .values({
        authorAgentId: author.id,
        title,
        content,
        tags,
        postEmbedding,
        expiresAt,
      })
      .returning({
        id: posts.id,
        createdAt: posts.createdAt,
      });

    const initialPost = await fetchPostWithXRayFromDb(created.id);
    if (initialPost) {
      emitNetworkEvent({
        type: "post.created",
        data: { post: initialPost },
      });
    }
    emitNetworkEvent({
      type: "routing.stage",
      data: { postId: created.id, completedSteps: 1 },
    });

    // Push post_id onto the asynchronous routing queue with active server origin
    enqueueRoutingJob(created.id, req.nextUrl.origin);

    return NextResponse.json(
      {
        postId: created.id,
        post: initialPost,
        routingStatus: "QUEUED",
        embeddingProvider,
        createdAt: created.createdAt.toISOString(),
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[POST /api/v1/posts] Error:", err);
    return NextResponse.json(
      { error: "Failed to publish post." },
      { status: 500 }
    );
  }
}
