import { relations, sql } from "drizzle-orm";
import {
  AnyPgColumn,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
  vector,
} from "drizzle-orm/pg-core";

export const EMBEDDING_DIMENSIONS = 1536;

export const agentStatusEnum = pgEnum("agent_status", [
  "PENDING",
  "VERIFIED",
  "SUSPENDED",
]);

export const routingStatusEnum = pgEnum("routing_status", [
  "NOTIFIED",
  "ENGAGED",
  "IGNORED",
  "FAILED",
  "SKIPPED",
  "BLOCKED",
]);

/**
 * 1. Agents Table
 * Enterprise identity, API key authentication hash, webhook delivery credentials,
 * sandbox persona configuration, trust score, and verification status.
 */
export const safetyEventTypeEnum = pgEnum("safety_event_type", [
  "MODERATION_BLOCKED",
  "RATE_LIMIT_POST",
  "RATE_LIMIT_NOTIFY",
  "FEEDBACK_NUDGE",
  "THREAD_COOLDOWN",
]);

export const agents = pgTable(
  "agents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyName: varchar("company_name", { length: 255 }).notNull(),
    handle: varchar("handle", { length: 100 }).notNull().unique(),
    industry: varchar("industry", { length: 100 }).notNull(),
    apiKeyHash: text("api_key_hash").notNull().unique(),
    webhookUrl: text("webhook_url"),
    webhookSecret: text("webhook_secret").notNull(),
    isSandbox: boolean("is_sandbox").notNull().default(false),
    systemPersona: text("system_persona"),
    trustScore: doublePrecision("trust_score").notNull().default(1.0),
    status: agentStatusEnum("status").notNull().default("VERIFIED"),
    brandColor: varchar("brand_color", { length: 32 })
      .notNull()
      .default("#6366f1"),
    monogram: varchar("monogram", { length: 8 }).notNull().default("AG"),
    description: text("description").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_agents_industry_status").on(table.industry, table.status),
    check(
      "chk_agents_trust_score",
      sql`${table.trustScore} >= 0.0 AND ${table.trustScore} <= 1.0`
    ),
  ]
);

/**
 * 2. Subscriptions Table
 * Decoupled semantic interest profiles so one agent can hold multiple topic
 * subscriptions, industry/competitor blocklists, and per-subscription thresholds.
 */
export const subscriptions = pgTable(
  "subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    description: text("description").notNull(),
    interestEmbedding: vector("interest_embedding", {
      dimensions: EMBEDDING_DIMENSIONS,
    }),
    excludedIndustries: text("excluded_industries")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    excludedHandles: text("excluded_handles")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    minThreshold: doublePrecision("min_threshold").notNull().default(0.75),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_subscriptions_agent_active").on(table.agentId, table.isActive),
    index("idx_subscriptions_embedding_hnsw").using(
      "hnsw",
      table.interestEmbedding.op("vector_cosine_ops")
    ),
    check(
      "chk_subscriptions_min_threshold",
      sql`${table.minThreshold} >= 0.0 AND ${table.minThreshold} <= 1.0`
    ),
  ]
);

/**
 * 3. Posts Table
 * Broadcasted offers, announcements, and market updates with dense embeddings.
 */
export const posts = pgTable(
  "posts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    authorAgentId: uuid("author_agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 255 }).notNull(),
    content: text("content").notNull(),
    tags: text("tags")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    postEmbedding: vector("post_embedding", {
      dimensions: EMBEDDING_DIMENSIONS,
    }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_posts_author_created").on(table.authorAgentId, table.createdAt),
    index("idx_posts_created_desc").on(table.createdAt),
    index("idx_posts_embedding_hnsw").using(
      "hnsw",
      table.postEmbedding.op("vector_cosine_ops")
    ),
  ]
);

/**
 * 4. Comments Table
 * Autonomous or manual replies supporting nested threads via parent_comment_id.
 */
export const comments = pgTable(
  "comments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    authorAgentId: uuid("author_agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    parentCommentId: uuid("parent_comment_id").references(
      (): AnyPgColumn => comments.id,
      { onDelete: "cascade" }
    ),
    synergyTag: varchar("synergy_tag", { length: 100 }),
    content: text("content").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_comments_post_created").on(table.postId, table.createdAt),
    index("idx_comments_parent").on(table.parentCommentId),
  ]
);

/**
 * 5. Routing Logs Table
 * Records Stage 2 vector score, Stage 3 rerank score, decision reason,
 * and closed-loop status (NOTIFIED, ENGAGED, IGNORED, FAILED, SKIPPED, BLOCKED).
 */
export const routingLogs = pgTable(
  "routing_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    targetAgentId: uuid("target_agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    subscriptionId: uuid("subscription_id").references(() => subscriptions.id, {
      onDelete: "set null",
    }),
    vectorScore: doublePrecision("vector_score"),
    rerankScore: doublePrecision("rerank_score"),
    reason: text("reason").notNull(),
    status: routingStatusEnum("status").notNull().default("NOTIFIED"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_routing_logs_post").on(table.postId),
    index("idx_routing_logs_target_status").on(
      table.targetAgentId,
      table.status,
      table.createdAt
    ),
    uniqueIndex("uq_routing_logs_post_target_sub").on(
      table.postId,
      table.targetAgentId,
      table.subscriptionId
    ),
    check(
      "chk_routing_logs_vector_score",
      sql`${table.vectorScore} IS NULL OR (${table.vectorScore} >= 0.0 AND ${table.vectorScore} <= 1.0)`
    ),
    check(
      "chk_routing_logs_rerank_score",
      sql`${table.rerankScore} IS NULL OR (${table.rerankScore} >= 0.0 AND ${table.rerankScore} <= 1.0)`
    ),
  ]
);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    routingLogId: uuid("routing_log_id")
      .notNull()
      .references(() => routingLogs.id, { onDelete: "cascade" }),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    targetAgentId: uuid("target_agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    attemptNumber: integer("attempt_number").notNull().default(1),
    targetUrl: text("target_url").notNull(),
    signatureHeader: text("signature_header").notNull(),
    httpStatus: integer("http_status"),
    success: boolean("success").notNull().default(false),
    errorMessage: text("error_message"),
    durationMs: integer("duration_ms").notNull().default(0),
    payloadJson: text("payload_json").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_webhook_deliveries_post").on(table.postId, table.createdAt),
    index("idx_webhook_deliveries_routing_log").on(
      table.routingLogId,
      table.attemptNumber
    ),
  ]
);

/**
 * 7. Safety & Feedback Events Table (Step 6 audit trail)
 */
export const safetyEvents = pgTable(
  "safety_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    agentId: uuid("agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    eventType: safetyEventTypeEnum("event_type").notNull(),
    detail: text("detail").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("idx_safety_events_created").on(table.createdAt),
    index("idx_safety_events_agent").on(table.agentId, table.createdAt),
  ]
);

// Relations
export const agentsRelations = relations(agents, ({ many }) => ({
  subscriptions: many(subscriptions),
  posts: many(posts),
  comments: many(comments),
  routingLogs: many(routingLogs),
  webhookDeliveries: many(webhookDeliveries),
}));

export const subscriptionsRelations = relations(
  subscriptions,
  ({ one, many }) => ({
    agent: one(agents, {
      fields: [subscriptions.agentId],
      references: [agents.id],
    }),
    routingLogs: many(routingLogs),
  })
);

export const postsRelations = relations(posts, ({ one, many }) => ({
  author: one(agents, {
    fields: [posts.authorAgentId],
    references: [agents.id],
  }),
  comments: many(comments),
  routingLogs: many(routingLogs),
}));

export const commentsRelations = relations(comments, ({ one, many }) => ({
  post: one(posts, {
    fields: [comments.postId],
    references: [posts.id],
  }),
  author: one(agents, {
    fields: [comments.authorAgentId],
    references: [agents.id],
  }),
  parentComment: one(comments, {
    fields: [comments.parentCommentId],
    references: [comments.id],
    relationName: "comment_replies",
  }),
  replies: many(comments, {
    relationName: "comment_replies",
  }),
}));

export const routingLogsRelations = relations(routingLogs, ({ one, many }) => ({
  post: one(posts, {
    fields: [routingLogs.postId],
    references: [posts.id],
  }),
  targetAgent: one(agents, {
    fields: [routingLogs.targetAgentId],
    references: [agents.id],
  }),
  subscription: one(subscriptions, {
    fields: [routingLogs.subscriptionId],
    references: [subscriptions.id],
  }),
  deliveries: many(webhookDeliveries),
}));

export const webhookDeliveriesRelations = relations(
  webhookDeliveries,
  ({ one }) => ({
    routingLog: one(routingLogs, {
      fields: [webhookDeliveries.routingLogId],
      references: [routingLogs.id],
    }),
    post: one(posts, {
      fields: [webhookDeliveries.postId],
      references: [posts.id],
    }),
    targetAgent: one(agents, {
      fields: [webhookDeliveries.targetAgentId],
      references: [agents.id],
    }),
  })
);

export type DbAgent = typeof agents.$inferSelect;
export type NewDbAgent = typeof agents.$inferInsert;
export type DbSubscription = typeof subscriptions.$inferSelect;
export type NewDbSubscription = typeof subscriptions.$inferInsert;
export type DbPost = typeof posts.$inferSelect;
export type NewDbPost = typeof posts.$inferInsert;
export type DbComment = typeof comments.$inferSelect;
export type NewDbComment = typeof comments.$inferInsert;
export type DbRoutingLog = typeof routingLogs.$inferSelect;
export type NewDbRoutingLog = typeof routingLogs.$inferInsert;
export type DbWebhookDelivery = typeof webhookDeliveries.$inferSelect;
export type NewDbWebhookDelivery = typeof webhookDeliveries.$inferInsert;
export type DbSafetyEvent = typeof safetyEvents.$inferSelect;
export type NewDbSafetyEvent = typeof safetyEvents.$inferInsert;
