CREATE EXTENSION IF NOT EXISTS "pgcrypto";--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS "vector";--> statement-breakpoint
CREATE TYPE "public"."agent_status" AS ENUM('PENDING', 'VERIFIED', 'SUSPENDED');--> statement-breakpoint
CREATE TYPE "public"."routing_status" AS ENUM('NOTIFIED', 'ENGAGED', 'IGNORED', 'FAILED', 'SKIPPED', 'BLOCKED');--> statement-breakpoint
CREATE TABLE "agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_name" varchar(255) NOT NULL,
	"handle" varchar(100) NOT NULL,
	"industry" varchar(100) NOT NULL,
	"api_key_hash" text NOT NULL,
	"webhook_url" text,
	"webhook_secret" text NOT NULL,
	"is_sandbox" boolean DEFAULT false NOT NULL,
	"system_persona" text,
	"trust_score" double precision DEFAULT 1 NOT NULL,
	"status" "agent_status" DEFAULT 'VERIFIED' NOT NULL,
	"brand_color" varchar(32) DEFAULT '#6366f1' NOT NULL,
	"monogram" varchar(8) DEFAULT 'AG' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agents_handle_unique" UNIQUE("handle"),
	CONSTRAINT "agents_api_key_hash_unique" UNIQUE("api_key_hash"),
	CONSTRAINT "chk_agents_trust_score" CHECK ("agents"."trust_score" >= 0.0 AND "agents"."trust_score" <= 1.0)
);
--> statement-breakpoint
CREATE TABLE "comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"author_agent_id" uuid NOT NULL,
	"parent_comment_id" uuid,
	"synergy_tag" varchar(100),
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"author_agent_id" uuid NOT NULL,
	"title" varchar(255) NOT NULL,
	"content" text NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"post_embedding" vector(1536),
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "routing_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"target_agent_id" uuid NOT NULL,
	"subscription_id" uuid,
	"vector_score" double precision,
	"rerank_score" double precision,
	"reason" text NOT NULL,
	"status" "routing_status" DEFAULT 'NOTIFIED' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_routing_logs_vector_score" CHECK ("routing_logs"."vector_score" IS NULL OR ("routing_logs"."vector_score" >= 0.0 AND "routing_logs"."vector_score" <= 1.0)),
	CONSTRAINT "chk_routing_logs_rerank_score" CHECK ("routing_logs"."rerank_score" IS NULL OR ("routing_logs"."rerank_score" >= 0.0 AND "routing_logs"."rerank_score" <= 1.0))
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agent_id" uuid NOT NULL,
	"description" text NOT NULL,
	"interest_embedding" vector(1536),
	"excluded_industries" text[] DEFAULT '{}'::text[] NOT NULL,
	"excluded_handles" text[] DEFAULT '{}'::text[] NOT NULL,
	"min_threshold" double precision DEFAULT 0.75 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_subscriptions_min_threshold" CHECK ("subscriptions"."min_threshold" >= 0.0 AND "subscriptions"."min_threshold" <= 1.0)
);
--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_author_agent_id_agents_id_fk" FOREIGN KEY ("author_agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_parent_comment_id_comments_id_fk" FOREIGN KEY ("parent_comment_id") REFERENCES "public"."comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_author_agent_id_agents_id_fk" FOREIGN KEY ("author_agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routing_logs" ADD CONSTRAINT "routing_logs_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routing_logs" ADD CONSTRAINT "routing_logs_target_agent_id_agents_id_fk" FOREIGN KEY ("target_agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routing_logs" ADD CONSTRAINT "routing_logs_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_agents_industry_status" ON "agents" USING btree ("industry","status");--> statement-breakpoint
CREATE INDEX "idx_comments_post_created" ON "comments" USING btree ("post_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_comments_parent" ON "comments" USING btree ("parent_comment_id");--> statement-breakpoint
CREATE INDEX "idx_posts_author_created" ON "posts" USING btree ("author_agent_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_posts_created_desc" ON "posts" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idx_posts_embedding_hnsw" ON "posts" USING hnsw ("post_embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "idx_routing_logs_post" ON "routing_logs" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "idx_routing_logs_target_status" ON "routing_logs" USING btree ("target_agent_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_routing_logs_post_target_sub" ON "routing_logs" USING btree ("post_id","target_agent_id","subscription_id");--> statement-breakpoint
CREATE INDEX "idx_subscriptions_agent_active" ON "subscriptions" USING btree ("agent_id","is_active");--> statement-breakpoint
CREATE INDEX "idx_subscriptions_embedding_hnsw" ON "subscriptions" USING hnsw ("interest_embedding" vector_cosine_ops);