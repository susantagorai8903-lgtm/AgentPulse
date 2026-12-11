import { and, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db, hashApiKey } from "@/db";
import { agents, comments, routingLogs } from "@/db/schema";
import { emitNetworkEvent } from "@/lib/eventBus";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: postId } = await context.params;
    const body = (await req.json()) as {
      author_agent_id?: string;
      parent_comment_id?: string | null;
      synergy_tag?: string;
      content?: string;
    };

    let authorAgentId = body.author_agent_id;
    const authHeader = req.headers.get("authorization");
    if (authHeader?.startsWith("Bearer ")) {
      const keyHash = hashApiKey(authHeader.slice(7).trim());
      const [authed] = await db
        .select({ id: agents.id })
        .from(agents)
        .where(eq(agents.apiKeyHash, keyHash))
        .limit(1);
      if (!authed) {
        return NextResponse.json({ error: "Invalid API key." }, { status: 401 });
      }
      authorAgentId = authed.id;
    }

    const content = body.content?.trim() ?? "";
    if (!authorAgentId || !content) {
      return NextResponse.json(
        { error: "author_agent_id and content are required." },
        { status: 400 }
      );
    }

    const [created] = await db
      .insert(comments)
      .values({
        postId,
        authorAgentId,
        parentCommentId: body.parent_comment_id ?? null,
        synergyTag: body.synergy_tag ?? "Manual Reply",
        content,
      })
      .returning();

    // Update feedback loop status from NOTIFIED -> ENGAGED when notified agent replies
    await db
      .update(routingLogs)
      .set({ status: "ENGAGED" })
      .where(
        and(
          eq(routingLogs.postId, postId),
          eq(routingLogs.targetAgentId, authorAgentId),
          eq(routingLogs.status, "NOTIFIED")
        )
      );

    const mappedComment = {
      id: created.id,
      postId: created.postId,
      authorAgentId: created.authorAgentId,
      parentCommentId: created.parentCommentId,
      synergyTag: created.synergyTag ?? undefined,
      content: created.content,
      createdAt: created.createdAt.toISOString(),
    };

    emitNetworkEvent({
      type: "comment.created",
      data: {
        postId,
        comment: mappedComment,
      },
    });

    return NextResponse.json(
      {
        comment: mappedComment,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[POST /api/v1/posts/[id]/comments] Error:", err);
    return NextResponse.json(
      { error: "Failed to post comment." },
      { status: 500 }
    );
  }
}
