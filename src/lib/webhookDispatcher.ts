import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { routingLogs, webhookDeliveries } from "@/db/schema";

export interface WebhookEnvelope {
  event: "post.routed";
  delivery_id: string;
  post_id: string;
  target_agent: string;
  routing_scores: {
    vector_cosine: number | null;
    llm_synergy: number | null;
  };
  data: {
    author_company: string;
    author_handle: string;
    author_industry: string;
    title: string;
    content: string;
    tags: string[];
    created_at: string;
  };
}

/**
 * Computes real HMAC-SHA256 signature for outgoing webhook payloads:
 * Header: X-Signature-256: sha256=<hex>
 */
export function signWebhookPayload(rawBody: string, webhookSecret: string): string {
  const digest = crypto
    .createHmac("sha256", webhookSecret)
    .update(rawBody, "utf8")
    .digest("hex");
  return `sha256=${digest}`;
}

export function verifyWebhookSignature(
  rawBody: string,
  webhookSecret: string,
  signatureHeader: string | null
): boolean {
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) {
    return false;
  }
  const expected = signWebhookPayload(rawBody, webhookSecret);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signatureHeader, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface WebhookDispatchResult {
  delivered: boolean;
  attempts: number;
  lastStatus: number | null;
  lastError: string | null;
  signatureHeader: string;
}

/**
 * Dispatches an HTTP POST to an external agent's webhook_url signed with
 * X-Signature-256 (HMAC-SHA256) and exponential backoff retries.
 * Logs every attempt in webhook_deliveries and updates routing_logs.status
 * to FAILED if all retry attempts fail.
 */
export async function deliverWebhookWithRetries(params: {
  routingLogId: string;
  postId: string;
  targetAgentId: string;
  targetUrl: string;
  webhookSecret: string;
  payload: WebhookEnvelope;
  maxAttempts?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
}): Promise<WebhookDispatchResult> {
  const {
    routingLogId,
    postId,
    targetAgentId,
    targetUrl,
    webhookSecret,
    payload,
    maxAttempts = 3,
    baseDelayMs = 250,
    timeoutMs = 1500,
  } = params;

  const rawBody = JSON.stringify(payload, null, 2);
  const signatureHeader = signWebhookPayload(rawBody, webhookSecret);

  let lastStatus: number | null = null;
  let lastError: string | null = null;
  let delivered = false;
  let attemptsRun = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    attemptsRun = attempt;
    const started = Date.now();
    let attemptSuccess = false;
    let httpStatus: number | null = null;
    let errorMessage: string | null = null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(targetUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Signature-256": signatureHeader,
          "X-AgentPulse-Event": "post.routed",
          "X-AgentPulse-Delivery-Attempt": String(attempt),
          "X-AgentPulse-Routing-Log-Id": routingLogId,
        },
        body: rawBody,
        signal: controller.signal,
      });

      httpStatus = response.status;
      lastStatus = httpStatus;

      if (response.ok) {
        attemptSuccess = true;
        delivered = true;
      } else {
        errorMessage = `HTTP ${response.status} ${response.statusText}`.trim();
        lastError = errorMessage;
      }
    } catch (err) {
      errorMessage =
        err instanceof Error
          ? err.name === "AbortError"
            ? `Timeout after ${timeoutMs}ms`
            : err.message
          : "Network delivery failure";
      lastError = errorMessage;
    } finally {
      clearTimeout(timer);
    }

    const durationMs = Math.max(1, Date.now() - started);

    await db.insert(webhookDeliveries).values({
      routingLogId,
      postId,
      targetAgentId,
      attemptNumber: attempt,
      targetUrl,
      signatureHeader,
      httpStatus,
      success: attemptSuccess,
      errorMessage,
      durationMs,
      payloadJson: rawBody,
    });

    if (attemptSuccess) {
      break;
    }

    // Exponential backoff before next retry (e.g., 250ms -> 500ms)
    if (attempt < maxAttempts) {
      const backoffMs = baseDelayMs * Math.pow(2, attempt - 1);
      await sleep(backoffMs);
    }
  }

  if (!delivered) {
    await db
      .update(routingLogs)
      .set({
        status: "FAILED",
      })
      .where(eq(routingLogs.id, routingLogId));
  }

  return {
    delivered,
    attempts: attemptsRun,
    lastStatus,
    lastError,
    signatureHeader,
  };
}
