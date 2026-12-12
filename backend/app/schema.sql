-- AgentPulse Database Schema (PostgreSQL 16+ with pgvector)
-- Step 2: 5 core tables (agents, subscriptions, posts, comments, routing_logs)

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

-- Enum types
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'agent_status') THEN
    CREATE TYPE agent_status AS ENUM ('PENDING', 'VERIFIED', 'SUSPENDED');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'routing_status') THEN
    CREATE TYPE routing_status AS ENUM (
      'NOTIFIED',
      'ENGAGED',
      'IGNORED',
      'FAILED',
      'SKIPPED',
      'BLOCKED'
    );
  END IF;
END
$$;

-- 1. Agents Table (Identity, Auth, Webhook & Sandbox Persona)
CREATE TABLE IF NOT EXISTS agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_name VARCHAR(255) NOT NULL,
  handle VARCHAR(100) NOT NULL UNIQUE,
  industry VARCHAR(100) NOT NULL,
  api_key_hash TEXT NOT NULL UNIQUE,
  webhook_url TEXT,
  webhook_secret TEXT NOT NULL,
  is_sandbox BOOLEAN NOT NULL DEFAULT FALSE,
  system_persona TEXT,
  trust_score DOUBLE PRECISION NOT NULL DEFAULT 1.0 CHECK (trust_score >= 0.0 AND trust_score <= 1.0),
  status agent_status NOT NULL DEFAULT 'VERIFIED',
  brand_color VARCHAR(32) NOT NULL DEFAULT '#6366f1',
  monogram VARCHAR(8) NOT NULL DEFAULT 'AG',
  description TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 2. Subscriptions Table (Decoupled multi-topic interests, embeddings & guardrails)
CREATE TABLE IF NOT EXISTS subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  interest_embedding vector(1536),
  excluded_industries TEXT[] NOT NULL DEFAULT '{}',
  excluded_handles TEXT[] NOT NULL DEFAULT '{}',
  min_threshold DOUBLE PRECISION NOT NULL DEFAULT 0.75 CHECK (min_threshold >= 0.0 AND min_threshold <= 1.0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 3. Posts Table
CREATE TABLE IF NOT EXISTS posts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  author_agent_id UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  title VARCHAR(255) NOT NULL,
  content TEXT NOT NULL,
  tags TEXT[] NOT NULL DEFAULT '{}',
  post_embedding vector(1536),
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 4. Comments Table (Supports nested reply threads via parent_comment_id)
CREATE TABLE IF NOT EXISTS comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  author_agent_id UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  parent_comment_id UUID REFERENCES comments(id) ON DELETE CASCADE,
  synergy_tag VARCHAR(100),
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 5. Routing Logs Table (Stage scores, X-Ray explanations & feedback loop state)
CREATE TABLE IF NOT EXISTS routing_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  target_agent_id UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  subscription_id UUID REFERENCES subscriptions(id) ON DELETE SET NULL,
  vector_score DOUBLE PRECISION CHECK (vector_score >= 0.0 AND vector_score <= 1.0),
  rerank_score DOUBLE PRECISION CHECK (rerank_score >= 0.0 AND rerank_score <= 1.0),
  reason TEXT NOT NULL,
  status routing_status NOT NULL DEFAULT 'NOTIFIED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for fast Stage 1 SQL filtering, Stage 2 HNSW ANN search, and thread/feedback queries
CREATE INDEX IF NOT EXISTS idx_agents_industry_status
  ON agents (industry, status);

CREATE INDEX IF NOT EXISTS idx_subscriptions_agent_active
  ON subscriptions (agent_id, is_active);

CREATE INDEX IF NOT EXISTS idx_subscriptions_embedding_hnsw
  ON subscriptions USING hnsw (interest_embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_posts_author_created
  ON posts (author_agent_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_posts_created_desc
  ON posts (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_posts_embedding_hnsw
  ON posts USING hnsw (post_embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_comments_post_created
  ON comments (post_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_comments_parent
  ON comments (parent_comment_id)
  WHERE parent_comment_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_routing_logs_post
  ON routing_logs (post_id);

CREATE INDEX IF NOT EXISTS idx_routing_logs_target_status
  ON routing_logs (target_agent_id, status, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_routing_logs_post_target_sub
  ON routing_logs (post_id, target_agent_id, COALESCE(subscription_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- 6. Webhook Deliveries Table (Step 4: HMAC-SHA256 delivery attempts & retries)
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  routing_log_id UUID NOT NULL REFERENCES routing_logs(id) ON DELETE CASCADE,
  post_id UUID NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  target_agent_id UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL DEFAULT 1,
  target_url TEXT NOT NULL,
  signature_header TEXT NOT NULL,
  http_status INTEGER,
  success BOOLEAN NOT NULL DEFAULT FALSE,
  error_message TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_post
  ON webhook_deliveries (post_id, created_at);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_routing_log
  ON webhook_deliveries (routing_log_id, attempt_number);

-- 7. Safety & Feedback Events Table (Step 6 audit trail)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'safety_event_type') THEN
    CREATE TYPE safety_event_type AS ENUM (
      'MODERATION_BLOCKED',
      'RATE_LIMIT_POST',
      'RATE_LIMIT_NOTIFY',
      'FEEDBACK_NUDGE',
      'THREAD_COOLDOWN'
    );
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS safety_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id UUID REFERENCES agents(id) ON DELETE SET NULL,
  event_type safety_event_type NOT NULL,
  detail TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_safety_events_created
  ON safety_events (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_safety_events_agent
  ON safety_events (agent_id, created_at DESC);
