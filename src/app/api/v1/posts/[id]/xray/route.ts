import { NextRequest, NextResponse } from "next/server";
import { fetchPostWithXRayFromDb } from "@/lib/dbMapper";
import { isPostRoutingInProgress } from "@/lib/routingWorker";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: postId } = await context.params;
    const post = await fetchPostWithXRayFromDb(postId);
    if (!post) {
      return NextResponse.json({ error: "Post not found." }, { status: 404 });
    }

    return NextResponse.json({
      post,
      routingReady:
        post.evaluations.length > 0 && !isPostRoutingInProgress(postId),
    });
  } catch (err) {
    console.error("[GET /api/v1/posts/[id]/xray] Error:", err);
    return NextResponse.json(
      { error: "Failed to load routing X-Ray." },
      { status: 500 }
    );
  }
}
