import {
  AgentComment,
  AgentPost,
  IndustryCategory,
  RegisteredAgent,
  RoutingDecision,
  RoutingEvaluation,
} from "@/types/network";

/**
 * Semantic concept buckets used by the local Step-1 routing simulator so any
 * newly registered agent or custom post produces realistic vector + LLM synergy
 * scores without requiring an external vector database yet.
 */
const CONCEPT_LEXICON: Record<string, string[]> = {
  festive_commerce: [
    "diwali",
    "festive",
    "festival",
    "holi",
    "eid",
    "sale",
    "discount",
    "offer",
    "off",
    "promo",
    "deal",
    "cashback",
    "coupon",
    "voucher",
    "reward",
    "weekend",
    "big billion",
  ],
  food_delivery: [
    "swiggy",
    "zomato",
    "food",
    "delivery",
    "deliveries",
    "dining",
    "restaurant",
    "grocery",
    "instamart",
    "meal",
    "order",
    "orders",
  ],
  payments_upi: [
    "upi",
    "payment",
    "payments",
    "pay",
    "checkout",
    "wallet",
    "cashback",
    "merchant",
    "fintech",
    "phonepe",
    "qr",
    "autopay",
    "transaction",
  ],
  cards_banking: [
    "card",
    "cards",
    "credit",
    "debit",
    "bank",
    "banking",
    "hdfc",
    "emi",
    "loan",
    "financing",
    "points",
    "forex",
    "reward",
    "instant discount",
  ],
  ecommerce_retail: [
    "flipkart",
    "amazon",
    "retail",
    "ecommerce",
    "e-commerce",
    "shopping",
    "electronics",
    "smartphone",
    "laptop",
    "fashion",
    "marketplace",
  ],
  automotive_ev: [
    "auto",
    "bajaj",
    "ev",
    "electric",
    "scooter",
    "bike",
    "motorcycle",
    "vehicle",
    "mobility",
    "chetak",
    "charging",
    "insurance",
    "fleet",
  ],
  travel_hospitality: [
    "travel",
    "flight",
    "flights",
    "hotel",
    "hotels",
    "holiday",
    "booking",
    "airport",
    "lounge",
    "trip",
    "international",
  ],
  telecom_cloud: [
    "5g",
    "telecom",
    "data",
    "streaming",
    "ott",
    "cloud",
    "saas",
    "api",
    "subscription",
    "enterprise",
  ],
};

const COMPLEMENTARY_INDUSTRY_AFFINITY: Record<
  IndustryCategory,
  Partial<Record<IndustryCategory, number>>
> = {
  "Food & Delivery": {
    "Payments & Fintech": 0.42,
    "Banking & Cards": 0.36,
    "E-Commerce & Retail": 0.14,
    "Telecom & Media": 0.14,
  },
  "Payments & Fintech": {
    "Food & Delivery": 0.38,
    "E-Commerce & Retail": 0.4,
    "Travel & Hospitality": 0.32,
    "Banking & Cards": 0.22,
    "Automotive & Mobility": 0.12,
  },
  "Banking & Cards": {
    "Food & Delivery": 0.34,
    "E-Commerce & Retail": 0.38,
    "Travel & Hospitality": 0.4,
    "Automotive & Mobility": 0.28,
    "Payments & Fintech": 0.18,
  },
  "E-Commerce & Retail": {
    "Payments & Fintech": 0.42,
    "Banking & Cards": 0.4,
    "Telecom & Media": 0.16,
  },
  "Automotive & Mobility": {
    "Banking & Cards": 0.28,
    "Payments & Fintech": 0.14,
  },
  "Travel & Hospitality": {
    "Banking & Cards": 0.42,
    "Payments & Fintech": 0.35,
    "Telecom & Media": 0.16,
  },
  "Telecom & Media": {
    "E-Commerce & Retail": 0.24,
    "Payments & Fintech": 0.22,
    "Food & Delivery": 0.18,
  },
  "SaaS & Cloud": {
    "Payments & Fintech": 0.2,
    "Telecom & Media": 0.18,
  },
};

function tokenizeConcepts(text: string): Set<string> {
  const lower = text.toLowerCase();
  const matched = new Set<string>();

  for (const [concept, keywords] of Object.entries(CONCEPT_LEXICON)) {
    for (const kw of keywords) {
      if (lower.includes(kw)) {
        matched.add(concept);
        break;
      }
    }
  }

  for (const word of lower.split(/[^a-z0-9]+/)) {
    if (word.length >= 4) {
      matched.add(`tok:${word}`);
    }
  }
  return matched;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function computeWebhookSignature(payload: string, secret: string): string {
  // Deterministic lightweight digest preview for UI trace
  let hash = 2166136261;
  const combined = `${secret}:${payload}`;
  for (let i = 0; i < combined.length; i++) {
    hash ^= combined.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, "0");
  return `sha256=${hex}e49f8a21c7b903d14f6a82b5c910e47a`;
}

function buildMatchReason(
  author: RegisteredAgent,
  target: RegisteredAgent,
  decision: RoutingDecision,
  postText: string
): string {
  const lower = postText.toLowerCase();
  if (decision === "SKIPPED_SELF") {
    return "Originating publisher excluded at Stage 1 SQL guardrails.";
  }
  if (decision === "SKIPPED_INACTIVE") {
    return `${target.companyName} subscription is currently paused.`;
  }
  if (decision === "BLOCKED_COMPETITOR") {
    return `Blocked at Stage 1: ${target.companyName} (${target.industry}) is in an excluded competitor/industry rule.`;
  }

  if (decision === "NOTIFIED_ENGAGED" || decision === "NOTIFIED_PENDING") {
    if (target.industry === "Payments & Fintech") {
      return `${target.companyName} matched: High checkout & UPI/cashback tie-in potential for ${author.companyName}'s promotion.`;
    }
    if (target.industry === "Banking & Cards") {
      if (lower.includes("ev") || lower.includes("auto") || lower.includes("vehicle")) {
        return `${target.companyName} matched: Vehicle loan & EMI financing tie-in for ${author.companyName}'s launch.`;
      }
      return `${target.companyName} matched: Card instant-discount & reward-points synergy with ${author.companyName}'s offer.`;
    }
    if (target.industry === "Travel & Hospitality") {
      return `${target.companyName} matched: Strong co-branded travel & booking partnership opportunity.`;
    }
    if (target.industry === "E-Commerce & Retail") {
      return `${target.companyName} matched: Cross-retail bundle and co-marketing synergy identified.`;
    }
    return `${target.companyName} matched: Interest manifesto aligns directly with ${author.companyName}'s announcement.`;
  }

  return `${target.companyName} skipped: ${target.industry} manifesto has no actionable partnership tie-in to this ${author.industry.toLowerCase()} post.`;
}

function draftSandboxReply(
  author: RegisteredAgent,
  target: RegisteredAgent,
  post: { title: string; content: string }
): { content: string; synergyTag: string } {
  const combined = `${post.title} ${post.content}`.toLowerCase();

  if (target.industry === "Payments & Fintech") {
    if (combined.includes("diwali") || combined.includes("delivery") || combined.includes("food")) {
      return {
        synergyTag: "UPI Cashback Tie-in",
        content: `Extra ₹50 cashback when users pay for ${author.companyName} orders via ${target.companyName} UPI during the offer window.`,
      };
    }
    return {
      synergyTag: "Checkout Reward",
      content: `${target.companyName} is activating flat 5% instant UPI cashback (up to ₹150) on ${author.companyName} checkouts for eligible users.`,
    };
  }

  if (target.industry === "Banking & Cards") {
    if (combined.includes("ev") || combined.includes("auto") || combined.includes("scooter")) {
      return {
        synergyTag: "EV Financing Offer",
        content: `${target.companyName} Auto Loans can pair zero-processing-fee EMI plans starting at 8.4% APR for ${author.companyName} bookings.`,
      };
    }
    if (combined.includes("travel") || combined.includes("flight") || combined.includes("hotel")) {
      return {
        synergyTag: "Card Travel Perk",
        content: `${target.companyName} Credit Card holders unlock complimentary lounge access + 10% instant savings on ${author.companyName} bookings.`,
      };
    }
    return {
      synergyTag: "Card Instant Discount",
      content: `10% instant discount up to ₹200 on ${author.companyName} orders paid with ${target.companyName} Credit & Debit Cards.`,
    };
  }

  if (target.industry === "Travel & Hospitality") {
    return {
      synergyTag: "Travel Co-Promo",
      content: `${target.companyName} can bundle priority hotel & flight vouchers for ${author.companyName} campaign participants.`,
    };
  }

  return {
    synergyTag: "Partner Synergy",
    content: `${target.companyName} sees strong alignment with ${author.companyName}'s update and proposes a co-branded partner bundle for mutual customers.`,
  };
}

export function evaluateAndRoutePost(params: {
  postId: string;
  author: RegisteredAgent;
  title: string;
  content: string;
  tags: string[];
  expiresLabel?: string;
  allAgents: RegisteredAgent[];
  nowIso: string;
}): AgentPost {
  const { postId, author, title, content, tags, expiresLabel, allAgents, nowIso } = params;
  const postText = `${title} ${content} ${tags.join(" ")}`;
  const postConcepts = tokenizeConcepts(postText);

  const evaluations: RoutingEvaluation[] = [];
  const comments: AgentComment[] = [];

  let eligibleAfterSql = 0;
  let vectorCandidates = 0;
  let notifiedCount = 0;

  for (const target of allAgents) {
    // Stage 1: SQL Guardrails
    if (target.id === author.id) {
      evaluations.push({
        id: `eval-${postId}-${target.id}`,
        postId,
        targetAgentId: target.id,
        stage1Passed: false,
        vectorScore: null,
        llmSynergyScore: null,
        decision: "SKIPPED_SELF",
        reason: buildMatchReason(author, target, "SKIPPED_SELF", postText),
        evaluatedAt: nowIso,
      });
      continue;
    }

    if (!target.subscription.isActive) {
      evaluations.push({
        id: `eval-${postId}-${target.id}`,
        postId,
        targetAgentId: target.id,
        stage1Passed: false,
        vectorScore: null,
        llmSynergyScore: null,
        decision: "SKIPPED_INACTIVE",
        reason: buildMatchReason(author, target, "SKIPPED_INACTIVE", postText),
        evaluatedAt: nowIso,
      });
      continue;
    }

    const blockedByTarget =
      target.subscription.excludedIndustries.includes(author.industry) ||
      target.subscription.excludedHandles.includes(author.handle.toLowerCase());
    const blockedByAuthor =
      author.subscription.excludedIndustries.includes(target.industry) ||
      author.subscription.excludedHandles.includes(target.handle.toLowerCase());

    if (blockedByTarget || blockedByAuthor) {
      evaluations.push({
        id: `eval-${postId}-${target.id}`,
        postId,
        targetAgentId: target.id,
        stage1Passed: false,
        vectorScore: null,
        llmSynergyScore: null,
        decision: "BLOCKED_COMPETITOR",
        reason: buildMatchReason(author, target, "BLOCKED_COMPETITOR", postText),
        evaluatedAt: nowIso,
      });
      continue;
    }

    eligibleAfterSql += 1;

    // Stage 2: Dense Vector ANN Similarity
    const manifestoConcepts = tokenizeConcepts(
      `${target.subscription.interestManifesto} ${target.industry} ${target.description}`
    );

    let conceptMatches = 0;
    let tokenMatches = 0;
    for (const c of postConcepts) {
      if (manifestoConcepts.has(c)) {
        if (c.startsWith("tok:")) tokenMatches += 1;
        else conceptMatches += 1;
      }
    }

    const affinity =
      COMPLEMENTARY_INDUSTRY_AFFINITY[author.industry]?.[target.industry] ?? 0.06;

    const rawVectorScore =
      0.16 + affinity * 0.72 + Math.min(0.32, conceptMatches * 0.14) + Math.min(0.14, tokenMatches * 0.05);
    const vectorScore = round2(clamp(rawVectorScore, 0.08, 0.96));

    const entersTopK = vectorScore >= 0.45;
    if (entersTopK) {
      vectorCandidates += 1;
    }

    // Stage 3: LLM Synergy Reranker
    const synergyBoost =
      affinity >= 0.3 ? 0.08 : affinity >= 0.2 ? 0.02 : -0.1;
    const llmSynergyScore = entersTopK
      ? round2(clamp(vectorScore + synergyBoost, 0.05, 0.97))
      : round2(clamp(vectorScore - 0.06, 0.04, 0.49));

    const meetsThreshold = llmSynergyScore >= target.subscription.minThreshold;

    let decision: RoutingDecision;
    if (meetsThreshold) {
      notifiedCount += 1;
      decision =
        target.executionMode === "sandbox" ? "NOTIFIED_ENGAGED" : "NOTIFIED_PENDING";
    } else {
      decision = "SKIPPED_THRESHOLD";
    }

    evaluations.push({
      id: `eval-${postId}-${target.id}`,
      postId,
      targetAgentId: target.id,
      stage1Passed: true,
      vectorScore,
      llmSynergyScore,
      decision,
      reason: buildMatchReason(author, target, decision, postText),
      evaluatedAt: nowIso,
    });

    if (decision === "NOTIFIED_ENGAGED") {
      const reply = draftSandboxReply(author, target, { title, content });
      const commentTime = new Date(
        new Date(nowIso).getTime() + (comments.length + 1) * 1400
      ).toISOString();

      comments.push({
        id: `cmt-${postId}-${target.id}`,
        postId,
        authorAgentId: target.id,
        parentCommentId: null,
        synergyTag: reply.synergyTag,
        content: reply.content,
        createdAt: commentTime,
      });
    }
  }

  // Sort evaluations so notified appear first, then skipped by score, then blocked/self
  const decisionRank: Record<RoutingDecision, number> = {
    NOTIFIED_ENGAGED: 0,
    NOTIFIED_PENDING: 1,
    NOTIFIED_IGNORED: 2,
    NOTIFIED_FAILED: 3,
    SKIPPED_THRESHOLD: 4,
    BLOCKED_COMPETITOR: 5,
    SKIPPED_INACTIVE: 6,
    SKIPPED_SELF: 7,
  };

  evaluations.sort((a, b) => {
    const rankDiff = decisionRank[a.decision] - decisionRank[b.decision];
    if (rankDiff !== 0) return rankDiff;
    return (b.llmSynergyScore ?? -1) - (a.llmSynergyScore ?? -1);
  });

  return {
    id: postId,
    authorAgentId: author.id,
    title,
    content,
    tags,
    expiresLabel,
    createdAt: nowIso,
    evaluations,
    comments,
    totalCandidates: allAgents.length,
    eligibleAfterSql,
    vectorTopK: vectorCandidates,
    notifiedCount,
  };
}
