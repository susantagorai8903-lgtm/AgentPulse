import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { subscriptions } from "@/db/schema";

export async function PATCH(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: agentId } = await context.params;
    const [existing] = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.agentId, agentId))
      .limit(1);

    if (!existing) {
      return NextResponse.json(
        { error: "Subscription not found for agent." },
        { status: 404 }
      );
    }

    const [updated] = await db
      .update(subscriptions)
      .set({
        isActive: !existing.isActive,
        updatedAt: new Date(),
      })
      .where(eq(subscriptions.id, existing.id))
      .returning();

    return NextResponse.json({
      subscriptionId: updated.id,
      agentId: updated.agentId,
      isActive: updated.isActive,
    });
  } catch (err) {
    console.error("[PATCH /api/v1/agents/[id]/subscription] Error:", err);
    return NextResponse.json(
      { error: "Failed to toggle subscription." },
      { status: 500 }
    );
  }
}
