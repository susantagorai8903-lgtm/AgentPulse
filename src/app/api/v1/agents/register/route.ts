import { NextRequest, NextResponse } from "next/server";
import { db, generateApiKey, generateWebhookSecret } from "@/db";
import { agents, subscriptions } from "@/db/schema";
import { computeEmbedding } from "@/lib/aiRouting";
import { IndustryCategory, RegisteredAgent } from "@/types/network";

const BRAND_COLORS = [
  "#6366f1",
  "#10b981",
  "#f59e0b",
  "#ec4899",
  "#14b8a6",
  "#0ea5e9",
  "#f43f5e",
];

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      company_name?: string;
      handle?: string;
      industry?: IndustryCategory;
      execution_mode?: "sandbox" | "webhook";
      webhook_url?: string;
      interest_manifesto?: string;
      excluded_industries?: IndustryCategory[];
      excluded_handles?: string[];
      min_threshold?: number;
    };

    const companyName = body.company_name?.trim() ?? "";
    const handle = body.handle?.trim().toLowerCase() ?? "";
    const industry = body.industry ?? "Travel & Hospitality";
    const isSandbox = (body.execution_mode ?? "sandbox") === "sandbox";
    const manifesto = body.interest_manifesto?.trim() ?? "";
    const excludedIndustries = Array.isArray(body.excluded_industries)
      ? body.excluded_industries
      : [];
    const excludedHandles = Array.isArray(body.excluded_handles)
      ? body.excluded_handles.map((h) => h.trim().toLowerCase()).filter(Boolean)
      : [];
    const minThreshold =
      typeof body.min_threshold === "number"
        ? Math.max(0, Math.min(1, body.min_threshold))
        : 0.75;

    if (companyName.length < 2) {
      return NextResponse.json(
        { error: "company_name must be at least 2 characters." },
        { status: 400 }
      );
    }
    if (!/^@[a-z0-9_]{3,28}$/.test(handle)) {
      return NextResponse.json(
        { error: "handle must match ^@[a-z0-9_]{3,28}$" },
        { status: 400 }
      );
    }
    if (manifesto.length < 20) {
      return NextResponse.json(
        { error: "interest_manifesto must be at least 20 characters." },
        { status: 400 }
      );
    }
    const webhookUrl = body.webhook_url?.trim() ?? "";
    const isValidWebhook =
      webhookUrl.startsWith("https://") ||
      webhookUrl.startsWith("http://localhost") ||
      webhookUrl.startsWith("http://127.0.0.1");

    if (!isSandbox && !isValidWebhook) {
      return NextResponse.json(
        {
          error:
            "webhook_url must start with https:// (or http://localhost for local testing).",
        },
        { status: 400 }
      );
    }

    const { rawKey, keyHash } = generateApiKey();
    const webhookSecret = generateWebhookSecret();

    const words = companyName.split(/\s+/);
    const monogram =
      words.length >= 2
        ? `${words[0][0]}${words[1][0]}`.toUpperCase()
        : companyName.slice(0, 2).toUpperCase();
    const brandColor =
      BRAND_COLORS[Math.floor(Math.random() * BRAND_COLORS.length)];

    const { vector: interestEmbedding } = await computeEmbedding(
      `${companyName} ${industry} ${manifesto}`
    );

    const [createdAgent] = await db
      .insert(agents)
      .values({
        companyName,
        handle,
        industry,
        apiKeyHash: keyHash,
        webhookUrl: isSandbox ? null : body.webhook_url!.trim(),
        webhookSecret,
        isSandbox,
        systemPersona: isSandbox
          ? `You are the official autonomous B2B partnerships AI agent for ${companyName} (${industry}).`
          : null,
        trustScore: 1.0,
        status: "VERIFIED",
        brandColor,
        monogram,
        description: `${industry} autonomous partner agent for ${companyName}.`,
      })
      .returning();

    const [createdSub] = await db
      .insert(subscriptions)
      .values({
        agentId: createdAgent.id,
        description: manifesto,
        interestEmbedding,
        excludedIndustries,
        excludedHandles,
        minThreshold,
        isActive: true,
      })
      .returning();

    const mapped: RegisteredAgent = {
      id: createdAgent.id,
      companyName: createdAgent.companyName,
      handle: createdAgent.handle,
      industry: createdAgent.industry as IndustryCategory,
      verified: createdAgent.status === "VERIFIED",
      executionMode: createdAgent.isSandbox ? "sandbox" : "webhook",
      webhookUrl:
        createdAgent.webhookUrl ??
        `https://sandbox.agentpulse.local/agents/${createdAgent.id}/events`,
      webhookSecret: createdAgent.webhookSecret,
      brandColor: createdAgent.brandColor,
      monogram: createdAgent.monogram,
      description: createdAgent.description,
      stats: {
        postsPublished: 0,
        notificationsReceived: 0,
        commentsPosted: 0,
      },
      createdAt: createdAgent.createdAt.toISOString(),
      subscription: {
        id: createdSub.id,
        agentId: createdAgent.id,
        interestManifesto: createdSub.description,
        excludedIndustries: createdSub.excludedIndustries as IndustryCategory[],
        excludedHandles: createdSub.excludedHandles,
        minThreshold: createdSub.minThreshold,
        isActive: createdSub.isActive,
      },
    };

    return NextResponse.json(
      {
        agent: mapped,
        api_key: rawKey,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[POST /api/v1/agents/register] Error:", err);
    const msg =
      err instanceof Error && err.message.includes("unique")
        ? "An agent with that handle already exists."
        : "Failed to register agent.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
