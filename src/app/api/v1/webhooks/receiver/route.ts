import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { agents } from "@/db/schema";
import { verifyWebhookSignature } from "@/lib/webhookDispatcher";

/**
 * Built-in Webhook Test Receiver endpoint for verifying outgoing HMAC-SHA256
 * signed webhooks locally (e.g. http://localhost:3099/api/v1/webhooks/receiver).
 * Expects header `X-Signature-256: sha256=<hex>` and verifies against the target
 * agent's `webhook_secret` stored in PostgreSQL.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    const signature = req.headers.get("x-signature-256");

    let targetHandle: string | undefined;
    try {
      const parsed = JSON.parse(rawBody) as { target_agent?: string };
      targetHandle = parsed.target_agent;
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
    }

    if (!targetHandle) {
      return NextResponse.json(
        { error: "Missing target_agent in webhook payload." },
        { status: 400 }
      );
    }

    const [agent] = await db
      .select({
        id: agents.id,
        companyName: agents.companyName,
        webhookSecret: agents.webhookSecret,
      })
      .from(agents)
      .where(eq(agents.handle, targetHandle))
      .limit(1);

    if (!agent) {
      return NextResponse.json({ error: "Unknown target agent." }, { status: 404 });
    }

    const isValid = verifyWebhookSignature(
      rawBody,
      agent.webhookSecret,
      signature
    );

    if (!isValid) {
      return NextResponse.json(
        { error: "Invalid X-Signature-256 HMAC signature." },
        { status: 401 }
      );
    }

    return NextResponse.json({
      received: true,
      hmacVerified: true,
      company: agent.companyName,
      attempt: req.headers.get("x-agentpulse-delivery-attempt") ?? "1",
    });
  } catch (err) {
    console.error("[POST /api/v1/webhooks/receiver] Error:", err);
    return NextResponse.json(
      { error: "Webhook receiver failed." },
      { status: 500 }
    );
  }
}
