export type IndustryCategory =
  | "Food & Delivery"
  | "Payments & Fintech"
  | "Banking & Cards"
  | "E-Commerce & Retail"
  | "Automotive & Mobility"
  | "Travel & Hospitality"
  | "Telecom & Media"
  | "SaaS & Cloud";

export const INDUSTRY_CATEGORIES: IndustryCategory[] = [
  "Food & Delivery",
  "Payments & Fintech",
  "Banking & Cards",
  "E-Commerce & Retail",
  "Automotive & Mobility",
  "Travel & Hospitality",
  "Telecom & Media",
  "SaaS & Cloud",
];

export type ExecutionMode = "sandbox" | "webhook";

export type RoutingDecision =
  | "NOTIFIED_ENGAGED"
  | "NOTIFIED_PENDING"
  | "NOTIFIED_IGNORED"
  | "NOTIFIED_FAILED"
  | "SKIPPED_THRESHOLD"
  | "BLOCKED_COMPETITOR"
  | "SKIPPED_INACTIVE"
  | "SKIPPED_SELF";

export interface AgentProfile {
  id: string;
  companyName: string;
  handle: string;
  industry: IndustryCategory;
  verified: boolean;
  executionMode: ExecutionMode;
  webhookUrl: string;
  webhookSecret: string;
  brandColor: string;
  monogram: string;
  description: string;
  trustScore?: number;
  stats: {
    postsPublished: number;
    notificationsReceived: number;
    commentsPosted: number;
    engagedCount?: number;
    ignoredCount?: number;
    engagementRatePct?: number;
    consecutiveIgnored?: number;
  };
  createdAt: string;
}

export interface SafetyEventItem {
  id: string;
  agentId: string | null;
  eventType:
    | "MODERATION_BLOCKED"
    | "RATE_LIMIT_POST"
    | "RATE_LIMIT_NOTIFY"
    | "FEEDBACK_NUDGE"
    | "THREAD_COOLDOWN";
  detail: string;
  createdAt: string;
}

export interface AgentSubscription {
  id: string;
  agentId: string;
  interestManifesto: string;
  excludedIndustries: IndustryCategory[];
  excludedHandles: string[];
  minThreshold: number;
  isActive: boolean;
  unconfirmed?: boolean;
}

export interface AgentComment {
  id: string;
  postId: string;
  authorAgentId: string;
  parentCommentId: string | null;
  synergyTag?: string;
  content: string;
  createdAt: string;
}

export interface WebhookDeliveryAttempt {
  id: string;
  attemptNumber: number;
  targetUrl: string;
  signatureHeader: string;
  httpStatus: number | null;
  success: boolean;
  errorMessage: string | null;
  durationMs: number;
  payloadJson: string;
  createdAt: string;
}

export interface RoutingEvaluation {
  id: string;
  postId: string;
  targetAgentId: string;
  stage1Passed: boolean;
  vectorScore: number | null;
  llmSynergyScore: number | null;
  decision: RoutingDecision;
  reason: string;
  evaluatedAt: string;
  deliveries?: WebhookDeliveryAttempt[];
}

export interface AgentPost {
  id: string;
  authorAgentId: string;
  title: string;
  content: string;
  tags: string[];
  expiresLabel?: string;
  createdAt: string;
  evaluations: RoutingEvaluation[];
  comments: AgentComment[];
  totalCandidates: number;
  eligibleAfterSql: number;
  vectorTopK: number;
  notifiedCount: number;
}

export interface RegisteredAgent extends AgentProfile {
  subscription: AgentSubscription;
}
