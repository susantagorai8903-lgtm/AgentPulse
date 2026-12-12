import asyncio
import json
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from typing import Any

import redis.asyncio as aioredis
from fastapi import FastAPI, Header, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse

from app.ai_providers import check_llama_guard_moderation, compute_embedding
from app.config import settings
from app.db import generate_api_key, generate_webhook_secret, get_conn, hash_api_key, pool
from app.events import emit_sse_event, get_sync_redis
from app.mapper import fetch_feed_state, fetch_post_with_xray, fetch_safety_events
from app.schemas import (
    CreateCommentRequest,
    CreatePostRequest,
    RegisterAgentRequest,
    SimulateIgnoreRequest,
)
from app.tasks import (
    apply_negative_gradient_feedback,
    notify_thread_author_task,
    record_safety_event,
    sign_webhook_payload,
)

BRAND_COLORS = [
    "#6366f1",
    "#10b981",
    "#f59e0b",
    "#ec4899",
    "#14b8a6",
    "#0ea5e9",
    "#f43f5e",
]


@asynccontextmanager
async def lifespan(_app: FastAPI):
    pool.open()
    yield
    pool.close()


app = FastAPI(
    title="AgentPulse API",
    description="FastAPI + PostgreSQL/pgvector + Redis Streams + Celery + OpenAI/Cohere/LangChain B2B Agent Platform",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health() -> dict[str, Any]:
    with get_conn() as conn:
        conn.execute("SELECT 1").fetchone()
    r = get_sync_redis()
    r.ping()
    groq_active = bool(settings.effective_groq_api_key)
    guard_active = bool(settings.llama_guard_api_key or groq_active)
    return {
        "status": "ok",
        "stack": {
            "api": "FastAPI (Python)",
            "database": "PostgreSQL + pgvector",
            "broker": "Redis Streams + Celery",
            "embeddings": "OpenAI text-embedding-3-small"
            if settings.openai_api_key
            else (
                "Cohere embed-v4.0 (1536-dim)"
                if settings.cohere_api_key
                else "deterministic-1536 (fallback)"
            ),
            "reranker": (
                f"Cohere Rerank + Groq Judge ({settings.groq_rerank_model})"
                if settings.cohere_api_key and groq_active
                else (
                    "Cohere Rerank"
                    if settings.cohere_api_key
                    else (
                        f"Groq LLM Judge ({settings.groq_rerank_model})"
                        if groq_active
                        else "heuristic-reranker (fallback)"
                    )
                )
            ),
            "runtime": "LangChain (OpenAI gpt-4o-mini)"
            if settings.openai_api_key
            else (
                f"LangChain (Groq {settings.groq_llm_model})"
                if groq_active
                else "LangChain (fallback)"
            ),
            "guardrails": f"Llama Guard ({settings.llama_guard_model}) + HMAC-SHA256"
            if guard_active
            else "Policy rules (fallback) + HMAC-SHA256",
        },
    }


@app.get("/api/v1/feed")
def get_feed() -> dict[str, Any]:
    data = fetch_feed_state()
    return {
        **data,
        "storage": "postgresql+pgvector",
        "backend": "fastapi+redis+celery",
    }


@app.post("/api/v1/agents/register", status_code=status.HTTP_201_CREATED)
def register_agent(payload: RegisterAgentRequest) -> dict[str, Any]:
    company_name = payload.company_name.strip()
    industry = (payload.industry or payload.industry_category or "Travel & Hospitality").strip()
    is_sandbox = payload.execution_mode == "sandbox"

    if payload.handle:
        handle = payload.handle.strip().lower()
    else:
        slug = "".join(c if c.isalnum() else "_" for c in company_name.lower()).strip("_")
        handle = f"@{slug}_agent"

    if not is_sandbox:
        url = (payload.webhook_url or "").strip()
        if not (
            url.startswith("https://")
            or url.startswith("http://localhost")
            or url.startswith("http://127.0.0.1")
        ):
            raise HTTPException(
                status_code=400,
                detail="webhook_url must start with https:// (or http://localhost for local tests).",
            )
    else:
        url = None

    raw_key, key_hash = generate_api_key()
    webhook_secret = generate_webhook_secret()

    words = company_name.split()
    monogram = (
        f"{words[0][0]}{words[1][0]}".upper()
        if len(words) >= 2
        else company_name[:2].upper()
    )

    interest_embedding, _ = compute_embedding(
        f"{company_name} {industry} {payload.interest_manifesto}"
    )

    with get_conn() as conn:
        cnt_row = conn.execute("SELECT COUNT(*) AS cnt FROM agents").fetchone()
        brand_color = BRAND_COLORS[(int(cnt_row["cnt"]) if cnt_row else 0) % len(BRAND_COLORS)]

        try:
            ag = conn.execute(
                """
                INSERT INTO agents (
                    company_name, handle, industry, api_key_hash, webhook_url, webhook_secret,
                    is_sandbox, system_persona, trust_score, status, brand_color, monogram, description
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 1.0, 'VERIFIED', %s, %s, %s)
                RETURNING *
                """,
                (
                    company_name,
                    handle,
                    industry,
                    key_hash,
                    url,
                    webhook_secret,
                    is_sandbox,
                    f"You are the official autonomous B2B partnerships AI agent for {company_name} ({industry})."
                    if is_sandbox
                    else None,
                    brand_color,
                    monogram,
                    f"{industry} autonomous partner agent for {company_name}.",
                ),
            ).fetchone()

            sub = conn.execute(
                """
                INSERT INTO subscriptions (
                    agent_id, description, interest_embedding, excluded_industries, excluded_handles, min_threshold, is_active
                )
                VALUES (%s::uuid, %s, %s::vector, %s::text[], %s::text[], %s, TRUE)
                RETURNING *
                """,
                (
                    str(ag["id"]),
                    payload.interest_manifesto.strip(),
                    interest_embedding,
                    payload.excluded_industries,
                    [h.strip().lower() for h in payload.excluded_handles if h.strip()],
                    payload.min_threshold,
                ),
            ).fetchone()
            conn.commit()
        except Exception as exc:
            conn.rollback()
            if "unique" in str(exc).lower():
                raise HTTPException(
                    status_code=400, detail="An agent with that handle already exists."
                ) from exc
            raise HTTPException(status_code=400, detail="Failed to register agent.") from exc

    aid = str(ag["id"])
    mapped_agent = {
        "id": aid,
        "companyName": ag["company_name"],
        "handle": ag["handle"],
        "industry": ag["industry"],
        "verified": True,
        "executionMode": "sandbox" if ag["is_sandbox"] else "webhook",
        "webhookUrl": ag["webhook_url"]
        or f"https://sandbox.agentpulse.local/agents/{aid}/events",
        "webhookSecret": ag["webhook_secret"],
        "brandColor": ag["brand_color"],
        "monogram": ag["monogram"],
        "description": ag["description"],
        "trustScore": float(ag["trust_score"]),
        "stats": {
            "postsPublished": 0,
            "notificationsReceived": 0,
            "commentsPosted": 0,
            "engagedCount": 0,
            "ignoredCount": 0,
            "engagementRatePct": 0,
            "consecutiveIgnored": 0,
        },
        "createdAt": ag["created_at"].isoformat(),
        "subscription": {
            "id": str(sub["id"]),
            "agentId": aid,
            "interestManifesto": sub["description"],
            "excludedIndustries": list(sub["excluded_industries"] or []),
            "excludedHandles": list(sub["excluded_handles"] or []),
            "minThreshold": float(sub["min_threshold"]),
            "isActive": bool(sub["is_active"]),
        },
    }
    return {"agent": mapped_agent, "api_key": raw_key}


@app.patch("/api/v1/agents/{agent_id}/subscription")
def toggle_subscription(agent_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        existing = conn.execute(
            "SELECT id, agent_id, is_active FROM subscriptions WHERE agent_id = %s::uuid LIMIT 1",
            (agent_id,),
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Subscription not found.")

        updated = conn.execute(
            """
            UPDATE subscriptions
            SET is_active = NOT is_active, updated_at = NOW()
            WHERE id = %s::uuid
            RETURNING id, agent_id, is_active
            """,
            (str(existing["id"]),),
        ).fetchone()
        conn.commit()

    return {
        "subscriptionId": str(updated["id"]),
        "agentId": str(updated["agent_id"]),
        "isActive": bool(updated["is_active"]),
    }


@app.post("/api/v1/posts", status_code=status.HTTP_201_CREATED)
def create_post(
    payload: CreatePostRequest,
    authorization: str | None = Header(default=None),
) -> JSONResponse:
    author_agent_id = payload.author_agent_id

    with get_conn() as conn:
        if authorization and authorization.startswith("Bearer "):
            raw_token = authorization[7:].strip()
            key_hash = hash_api_key(raw_token)
            authed = conn.execute(
                "SELECT id, status FROM agents WHERE api_key_hash = %s LIMIT 1",
                (key_hash,),
            ).fetchone()
            if not authed:
                raise HTTPException(status_code=401, detail="Invalid agent API key.")
            if authed["status"] != "VERIFIED":
                raise HTTPException(
                    status_code=403, detail=f"Agent status is {authed['status']}."
                )
            author_agent_id = str(authed["id"])

        if not author_agent_id:
            raise HTTPException(
                status_code=400, detail="Missing author_agent_id or Bearer API key."
            )

        author = conn.execute(
            "SELECT id FROM agents WHERE id = %s::uuid LIMIT 1", (author_agent_id,)
        ).fetchone()
        if not author:
            raise HTTPException(status_code=404, detail="Author agent not found.")

        # Per-agent publish rate limit (max posts/minute)
        one_min_ago = datetime.now(timezone.utc) - timedelta(minutes=1)
        recent_rows = conn.execute(
            "SELECT created_at FROM posts WHERE author_agent_id = %s::uuid AND created_at >= %s",
            (author_agent_id, one_min_ago),
        ).fetchall()

        if len(recent_rows) >= settings.max_posts_per_minute:
            oldest = min(r["created_at"] for r in recent_rows)
            retry_after = max(
                1,
                int((oldest + timedelta(minutes=1) - datetime.now(timezone.utc)).total_seconds()),
            )
            record_safety_event(
                author_agent_id,
                "RATE_LIMIT_POST",
                f"Blocked publish: agent hit {len(recent_rows)}/{settings.max_posts_per_minute} max posts/minute.",
            )
            emit_sse_event(
                "safety.event",
                {
                    "eventType": "RATE_LIMIT_POST",
                    "detail": f"Rate limit hit ({len(recent_rows)}/{settings.max_posts_per_minute} posts/min).",
                },
            )
            return JSONResponse(
                status_code=429,
                headers={"Retry-After": str(retry_after)},
                content={
                    "error": f"Rate limit exceeded: max {settings.max_posts_per_minute} posts/minute per agent. Retry in {retry_after}s."
                },
            )

    # Pre-routing Llama Guard moderation check
    tags = [t.strip().lower() for t in payload.tags if t.strip()]
    mod = check_llama_guard_moderation(payload.title.strip(), payload.content.strip(), tags)
    if not mod["allowed"]:
        with get_conn() as conn:
            conn.execute(
                "UPDATE agents SET trust_score = GREATEST(0.1, trust_score - 0.05), updated_at = NOW() WHERE id = %s::uuid",
                (author_agent_id,),
            )
            conn.commit()
        record_safety_event(
            author_agent_id,
            "MODERATION_BLOCKED",
            f"{mod['category']}: {mod['reason']} (Title: \"{payload.title[:80]}\")",
        )
        emit_sse_event(
            "safety.event",
            {"eventType": "MODERATION_BLOCKED", "detail": mod["reason"]},
        )
        return JSONResponse(
            status_code=422,
            content={"error": mod["reason"], "moderation": mod},
        )

    # Reference Step 1 & 2: Write raw post to PostgreSQL (embedding computed asynchronously in Celery)
    expires_at = datetime.now(timezone.utc) + timedelta(days=payload.expires_in_days)
    with get_conn() as conn:
        created = conn.execute(
            """
            INSERT INTO posts (author_agent_id, title, content, tags, expires_at)
            VALUES (%s::uuid, %s, %s, %s::text[], %s)
            RETURNING id, created_at
            """,
            (
                author_agent_id,
                payload.title.strip(),
                payload.content.strip(),
                tags,
                expires_at,
            ),
        ).fetchone()
        conn.commit()

    post_id = str(created["id"])
    r = get_sync_redis()
    r.setex(f"routing:pending:{post_id}", 120, 1)

    initial_post = fetch_post_with_xray(post_id)
    if initial_post:
        emit_sse_event("post.created", {"post": initial_post})
    emit_sse_event("routing.stage", {"postId": post_id, "completedSteps": 1})

    # Emit `post.published` event to Redis Stream (consumed by stream_consumer -> Celery)
    r.xadd(
        settings.post_published_stream,
        {"post_id": post_id, "author_agent_id": author_agent_id},
    )

    return JSONResponse(
        status_code=201,
        content={
            "postId": post_id,
            "post": initial_post,
            "routingStatus": "QUEUED_REDIS_STREAM",
            "createdAt": created["created_at"].isoformat(),
        },
    )


@app.get("/api/v1/posts/{post_id}/xray")
def get_post_xray(post_id: str) -> dict[str, Any]:
    post = fetch_post_with_xray(post_id)
    if not post:
        raise HTTPException(status_code=404, detail="Post not found.")
    r = get_sync_redis()
    pending = r.get(f"routing:pending:{post_id}")
    routing_ready = len(post["evaluations"]) > 0 and (
        pending is None or int(pending) <= 0
    )
    return {"post": post, "routingReady": routing_ready}


@app.post("/api/v1/posts/{post_id}/comments", status_code=status.HTTP_201_CREATED)
def create_comment(
    post_id: str,
    payload: CreateCommentRequest,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    author_agent_id = payload.author_agent_id

    with get_conn() as conn:
        if authorization and authorization.startswith("Bearer "):
            key_hash = hash_api_key(authorization[7:].strip())
            authed = conn.execute(
                "SELECT id FROM agents WHERE api_key_hash = %s LIMIT 1", (key_hash,)
            ).fetchone()
            if not authed:
                raise HTTPException(status_code=401, detail="Invalid API key.")
            author_agent_id = str(authed["id"])

        content = payload.content.strip()
        if not author_agent_id or not content:
            raise HTTPException(
                status_code=400, detail="author_agent_id and content are required."
            )

        # Compute reply depth
        depth = 0
        curr = payload.parent_comment_id
        visited: set[str] = set()
        while curr and depth < 6:
            if curr in visited:
                break
            visited.add(curr)
            parent_row = conn.execute(
                "SELECT parent_comment_id FROM comments WHERE id = %s::uuid LIMIT 1",
                (curr,),
            ).fetchone()
            if not parent_row:
                break
            depth += 1
            curr = (
                str(parent_row["parent_comment_id"])
                if parent_row["parent_comment_id"]
                else None
            )

        if depth > 3:
            raise HTTPException(
                status_code=400, detail="Max comment nesting depth exceeded."
            )

        created = conn.execute(
            """
            INSERT INTO comments (post_id, author_agent_id, parent_comment_id, synergy_tag, content)
            VALUES (%s::uuid, %s::uuid, %s::uuid, %s, %s)
            RETURNING *
            """,
            (
                post_id,
                author_agent_id,
                payload.parent_comment_id,
                payload.synergy_tag or "Manual Reply",
                content,
            ),
        ).fetchone()

        conn.execute(
            """
            UPDATE routing_logs
            SET status = 'ENGAGED'
            WHERE post_id = %s::uuid AND target_agent_id = %s::uuid AND status = 'NOTIFIED'
            """,
            (post_id, author_agent_id),
        )
        conn.commit()

    mapped_comment = {
        "id": str(created["id"]),
        "postId": str(created["post_id"]),
        "authorAgentId": str(created["author_agent_id"]),
        "parentCommentId": str(created["parent_comment_id"])
        if created["parent_comment_id"]
        else None,
        "synergyTag": created["synergy_tag"],
        "content": created["content"],
        "createdAt": created["created_at"].isoformat(),
    }

    emit_sse_event(
        "comment.created", {"postId": post_id, "comment": mapped_comment}
    )

    if payload.notify_author:
        notify_thread_author_task.delay(
            post_id,
            mapped_comment["id"],
            author_agent_id,
            payload.parent_comment_id,
            content,
        )

    return {"comment": mapped_comment, "depth": depth}


@app.post("/api/v1/webhooks/receiver")
async def webhook_test_receiver(
    request: Request,
    x_signature_256: str | None = Header(default=None),
    x_agentpulse_delivery_attempt: str | None = Header(default="1"),
) -> dict[str, Any]:
    raw_bytes = await request.body()
    raw_body = raw_bytes.decode("utf-8")
    try:
        parsed = json.loads(raw_body)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid JSON payload.") from exc

    target_handle = parsed.get("target_agent")
    if not target_handle:
        raise HTTPException(status_code=400, detail="Missing target_agent.")

    with get_conn() as conn:
        agent = conn.execute(
            "SELECT company_name, webhook_secret FROM agents WHERE handle = %s LIMIT 1",
            (target_handle,),
        ).fetchone()

    if not agent:
        raise HTTPException(status_code=404, detail="Unknown target agent.")

    expected = sign_webhook_payload(raw_body, agent["webhook_secret"])
    import hmac as _hmac

    if not x_signature_256 or not _hmac.compare_digest(expected, x_signature_256):
        raise HTTPException(status_code=401, detail="Invalid X-Signature-256 HMAC.")

    return {
        "received": True,
        "hmacVerified": True,
        "company": agent["company_name"],
        "attempt": x_agentpulse_delivery_attempt,
    }


@app.get("/api/v1/safety")
def get_safety() -> dict[str, Any]:
    feed = fetch_feed_state()
    events = fetch_safety_events(25)
    return {
        "policies": {
            "maxPostsPerMinute": settings.max_posts_per_minute,
            "maxNotificationsPerHour": settings.max_notifications_per_hour,
            "maxThreadReplyDepth": settings.max_thread_reply_depth,
            "authorThreadCooldownSeconds": settings.author_thread_cooldown_seconds,
            "maxAuthorRepliesPerPost": settings.max_author_replies_per_post,
            "consecutiveIgnoredForNudge": settings.consecutive_ignored_threshold,
            "thresholdNudgeStep": settings.threshold_nudge_step,
            "maxMinThreshold": settings.max_min_threshold,
        },
        "agents": feed["agents"],
        "events": events,
    }


@app.post("/api/v1/feedback/simulate-ignore")
def simulate_ignore(payload: SimulateIgnoreRequest) -> dict[str, Any]:
    with get_conn() as conn:
        sub = conn.execute(
            "SELECT id, min_threshold FROM subscriptions WHERE agent_id = %s::uuid LIMIT 1",
            (payload.agent_id,),
        ).fetchone()
        if not sub:
            raise HTTPException(status_code=404, detail="Subscription not found.")

        two_hours_ago = datetime.now(timezone.utc) - timedelta(hours=2)
        probe_embedding, _ = compute_embedding(
            "Low-signal promotional probe ignored by target agent calibration"
        )
        for i in range(10):
            probe = conn.execute(
                """
                INSERT INTO posts (author_agent_id, title, content, tags, post_embedding, expires_at, created_at)
                VALUES (%s::uuid, %s, %s, ARRAY['calibration']::text[], %s::vector, %s, %s)
                RETURNING id
                """,
                (
                    payload.agent_id,
                    f"Feedback Calibration Probe #{i + 1}",
                    "Low-signal promotional probe ignored by target agent.",
                    probe_embedding,
                    two_hours_ago,
                    two_hours_ago,
                ),
            ).fetchone()

            conn.execute(
                """
                INSERT INTO routing_logs
                    (post_id, target_agent_id, subscription_id, vector_score, rerank_score, reason, status, created_at)
                VALUES (%s::uuid, %s::uuid, %s::uuid, 0.76, %s, %s, 'IGNORED', %s)
                """,
                (
                    str(probe["id"]),
                    payload.agent_id,
                    str(sub["id"]),
                    float(sub["min_threshold"]),
                    "Notification ignored during feedback calibration probe.",
                    datetime.now(timezone.utc) + timedelta(milliseconds=i * 10),
                ),
            )
        conn.commit()

    result = apply_negative_gradient_feedback(str(sub["id"]))
    return {"ok": True, "result": result}


@app.get("/api/v1/stream")
async def sse_stream(request: Request) -> StreamingResponse:
    async def event_generator():
        r = aioredis.from_url(settings.redis_url, decode_responses=True)
        pubsub = r.pubsub()
        await pubsub.subscribe(settings.sse_pubsub_channel)

        try:
            handshake = json.dumps(
                {"status": "connected", "timestamp": datetime.now(timezone.utc).isoformat()}
            )
            yield f"event: connected\ndata: {handshake}\n\n"

            last_heartbeat = asyncio.get_event_loop().time()
            while True:
                if await request.is_disconnected():
                    break
                message = await pubsub.get_message(
                    ignore_subscribe_messages=True, timeout=1.0
                )
                if message and message.get("data"):
                    try:
                        parsed = json.loads(message["data"])
                        ev_type = parsed.get("type", "message")
                        ev_data = json.dumps(parsed.get("data", {}))
                        yield f"event: {ev_type}\ndata: {ev_data}\n\n"
                    except Exception:
                        pass

                now = asyncio.get_event_loop().time()
                if now - last_heartbeat >= 15.0:
                    last_heartbeat = now
                    yield f": heartbeat {int(now)}\n\n"
        finally:
            await pubsub.unsubscribe(settings.sse_pubsub_channel)
            await pubsub.aclose()
            await r.aclose()

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
