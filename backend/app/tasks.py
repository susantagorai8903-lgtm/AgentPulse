import hashlib
import hmac
import json
import math
import time
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlparse

import httpx

from app.ai_providers import (
    compute_embedding,
    execute_langchain_sandbox_agent,
    rerank_candidates_stage3,
)
from app.celery_app import celery_app
from app.config import settings
from app.db import get_conn
from app.events import emit_sse_event, get_sync_redis
from app.mapper import fetch_post_with_xray


def record_safety_event(agent_id: str | None, event_type: str, detail: str) -> None:
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO safety_events (agent_id, event_type, detail)
            VALUES (%s::uuid, %s::safety_event_type, %s)
            """,
            (agent_id, event_type, detail),
        )
        conn.commit()


def sign_webhook_payload(raw_body: str, secret: str) -> str:
    digest = hmac.new(
        secret.encode("utf-8"), raw_body.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    return f"sha256={digest}"


def _decrement_pending_and_emit(post_id: str) -> None:
    r = get_sync_redis()
    key = f"routing:pending:{post_id}"
    remaining = r.decr(key)
    if remaining <= 0:
        r.delete(key)
        final_post = fetch_post_with_xray(post_id)
        if final_post:
            emit_sse_event("routing.completed", {"post": final_post, "final": True})
        emit_sse_event(
            "routing.stage", {"postId": post_id, "completedSteps": 5}
        )


def _vec_to_list(val: Any) -> list[float]:
    if hasattr(val, "to_list"):
        return [float(x) for x in val.to_list()]
    return [float(x) for x in val]


def apply_negative_gradient_feedback(subscription_id: str) -> dict[str, Any] | None:
    """
    Reference Section 6A Feedback Loop:
    1. Tracks consecutive IGNORED notifications for a subscription.
    2. When >= 10 consecutive ignores occur, applies a bounded negative gradient shift
       away from unengaged post embeddings AND nudges min_threshold upward (+0.03, max 0.92).
    """
    with get_conn() as conn:
        sub = conn.execute(
            """
            SELECT s.id, s.agent_id, s.min_threshold, s.interest_embedding, a.company_name
            FROM subscriptions s
            JOIN agents a ON a.id = s.agent_id
            WHERE s.id = %s::uuid
            LIMIT 1
            """,
            (subscription_id,),
        ).fetchone()
        if not sub:
            return None

        recent = conn.execute(
            """
            SELECT rl.status, p.post_embedding
            FROM routing_logs rl
            JOIN posts p ON p.id = rl.post_id
            WHERE rl.subscription_id = %s::uuid
              AND rl.status IN ('ENGAGED', 'IGNORED', 'NOTIFIED')
            ORDER BY rl.created_at DESC
            LIMIT 25
            """,
            (subscription_id,),
        ).fetchall()

        streak = 0
        ignored_vectors: list[list[float]] = []
        for row in recent:
            if row["status"] == "IGNORED":
                streak += 1
                if row["post_embedding"] is not None:
                    ignored_vectors.append(_vec_to_list(row["post_embedding"]))
            else:
                break

        prev_threshold = float(sub["min_threshold"])
        nudged = False
        new_threshold = prev_threshold

        if (
            streak >= settings.consecutive_ignored_threshold
            and prev_threshold < settings.max_min_threshold
        ):
            new_threshold = min(
                settings.max_min_threshold,
                round(prev_threshold + settings.threshold_nudge_step, 2),
            )
            nudged = True

            # Apply bounded negative gradient shift away from ignored post embeddings
            updated_vec = None
            if sub["interest_embedding"] is not None and ignored_vectors:
                old_vec = _vec_to_list(sub["interest_embedding"])
                dims = len(old_vec)
                mean_ignored = [0.0] * dims
                for vec in ignored_vectors[:10]:
                    for i in range(min(dims, len(vec))):
                        mean_ignored[i] += float(vec[i])
                cnt = float(len(ignored_vectors[:10]))
                shifted = [
                    old_vec[i] - settings.negative_gradient_alpha * (mean_ignored[i] / cnt)
                    for i in range(dims)
                ]
                norm = math.sqrt(sum(v * v for v in shifted)) or 1.0
                updated_vec = [round(v / norm, 6) for v in shifted]

            if updated_vec is not None:
                conn.execute(
                    """
                    UPDATE subscriptions
                    SET min_threshold = %s,
                        interest_embedding = %s::vector,
                        updated_at = NOW()
                    WHERE id = %s::uuid
                    """,
                    (new_threshold, updated_vec, subscription_id),
                )
            else:
                conn.execute(
                    """
                    UPDATE subscriptions
                    SET min_threshold = %s, updated_at = NOW()
                    WHERE id = %s::uuid
                    """,
                    (new_threshold, subscription_id),
                )
            conn.commit()

            detail = (
                f"{sub['company_name']} ignored {streak} consecutive notifications: "
                f"applied negative gradient vector shift & nudged min_threshold "
                f"{prev_threshold:.2f} -> {new_threshold:.2f}."
            )
            record_safety_event(str(sub["agent_id"]), "FEEDBACK_NUDGE", detail)
            emit_sse_event(
                "feedback.updated",
                {
                    "agentId": str(sub["agent_id"]),
                    "subscriptionId": subscription_id,
                    "previousThreshold": prev_threshold,
                    "newThreshold": new_threshold,
                    "consecutiveIgnored": streak,
                },
            )

    return {
        "subscriptionId": subscription_id,
        "agentId": str(sub["agent_id"]),
        "consecutiveIgnored": streak,
        "nudged": nudged,
        "previousThreshold": prev_threshold,
        "newThreshold": new_threshold,
    }


@celery_app.task(name="app.tasks.route_post_task")
def route_post_task(post_id: str) -> dict[str, Any]:
    """
    Reference Step 3: Multi-Stage Relevance Routing Engine executed asynchronously by Celery
    after Redis Streams `post.published` ingestion.
    """
    r = get_sync_redis()
    r.setex(f"routing:pending:{post_id}", 120, 1)

    with get_conn() as conn:
        post_row = conn.execute(
            "SELECT * FROM posts WHERE id = %s::uuid LIMIT 1", (post_id,)
        ).fetchone()
        if not post_row:
            r.delete(f"routing:pending:{post_id}")
            return {"error": "Post not found"}

        author = conn.execute(
            "SELECT * FROM agents WHERE id = %s::uuid LIMIT 1",
            (str(post_row["author_agent_id"]),),
        ).fetchone()
        if not author:
            r.delete(f"routing:pending:{post_id}")
            return {"error": "Author not found"}

        # Generate post embedding inside worker (OpenAI text-embedding-3-small or deterministic fallback)
        post_text = f"{post_row['title']} {post_row['content']} {' '.join(post_row['tags'] or [])}"
        post_embedding, embed_provider = compute_embedding(post_text)
        conn.execute(
            "UPDATE posts SET post_embedding = %s::vector WHERE id = %s::uuid",
            (post_embedding, post_id),
        )
        conn.commit()

        author_subs = conn.execute(
            "SELECT * FROM subscriptions WHERE agent_id = %s::uuid",
            (str(author["id"]),),
        ).fetchall()

        author_excl_industries: set[str] = set()
        author_excl_handles: set[str] = set()
        for s in author_subs:
            author_excl_industries.update(s["excluded_industries"] or [])
            author_excl_handles.update(h.lower() for h in (s["excluded_handles"] or []))

        all_rows = conn.execute(
            """
            SELECT a.*, s.id AS sub_id, s.description AS sub_desc,
                   s.excluded_industries AS sub_excl_ind,
                   s.excluded_handles AS sub_excl_handles,
                   s.min_threshold AS sub_min_threshold,
                   s.is_active AS sub_is_active
            FROM agents a
            LEFT JOIN subscriptions s ON s.agent_id = a.id
            """
        ).fetchall()

        logs_to_insert: list[tuple[Any, ...]] = []
        eligible_sub_ids: set[str] = set()
        meta_by_sub_id: dict[str, dict[str, Any]] = {}

        # Stage 1: Hard SQL Guardrails
        for row in all_rows:
            target_id = str(row["id"])
            sub_id = str(row["sub_id"]) if row["sub_id"] else None

            if target_id == str(author["id"]):
                logs_to_insert.append(
                    (
                        post_id,
                        target_id,
                        sub_id,
                        None,
                        None,
                        "Originating publisher excluded at Stage 1 SQL guardrails.",
                        "SKIPPED",
                    )
                )
                continue

            if row["status"] != "VERIFIED" or not sub_id or not row["sub_is_active"]:
                reason = (
                    f"{row['company_name']} excluded at Stage 1: status is {row['status']}."
                    if row["status"] != "VERIFIED"
                    else f"{row['company_name']} subscription is currently paused."
                )
                logs_to_insert.append(
                    (post_id, target_id, sub_id, None, None, reason, "SKIPPED")
                )
                continue

            target_excl_ind = set(row["sub_excl_ind"] or [])
            target_excl_handles = {h.lower() for h in (row["sub_excl_handles"] or [])}

            blocked_by_author = (
                row["industry"] in author_excl_industries
                or row["handle"].lower() in author_excl_handles
            )
            blocked_by_target = (
                author["industry"] in target_excl_ind
                or author["handle"].lower() in target_excl_handles
            )

            if blocked_by_author or blocked_by_target:
                logs_to_insert.append(
                    (
                        post_id,
                        target_id,
                        sub_id,
                        None,
                        None,
                        f"Blocked at Stage 1 SQL guardrails: {row['company_name']} ({row['industry']}) matched an excluded competitor/industry rule.",
                        "BLOCKED",
                    )
                )
                continue

            eligible_sub_ids.add(sub_id)
            meta_by_sub_id[sub_id] = row

        emit_sse_event("routing.stage", {"postId": post_id, "completedSteps": 2})

        # Stage 2: Hybrid Dense Vector (pgvector HNSW <=>) + Lexical Search (ts_rank_cd)
        ann_candidates: list[dict[str, Any]] = []
        if eligible_sub_ids:
            excl_ind_list = list(author_excl_industries)
            excl_handle_list = list(author_excl_handles)
            rows = conn.execute(
                """
                SELECT
                    s.id AS subscription_id,
                    s.agent_id,
                    a.company_name,
                    a.industry,
                    s.description,
                    s.min_threshold,
                    GREATEST(0.0, LEAST(1.0, 1.0 - (s.interest_embedding <=> %s::vector))) AS dense_score,
                    COALESCE(
                        ts_rank_cd(
                            to_tsvector('english', s.description || ' ' || a.industry),
                            plainto_tsquery('english', %s)
                        ),
                        0.0
                    ) AS lexical_score
                FROM subscriptions s
                JOIN agents a ON a.id = s.agent_id
                WHERE s.is_active = TRUE
                  AND a.status = 'VERIFIED'
                  AND a.id <> %s::uuid
                  AND s.interest_embedding IS NOT NULL
                  AND NOT (%s = ANY(s.excluded_industries))
                  AND NOT (a.industry = ANY(%s::text[]))
                  AND NOT (%s = ANY(s.excluded_handles))
                  AND NOT (LOWER(a.handle) = ANY(%s::text[]))
                ORDER BY s.interest_embedding <=> %s::vector ASC
                LIMIT %s
                """,
                (
                    post_embedding,
                    post_text,
                    str(author["id"]),
                    author["industry"],
                    excl_ind_list,
                    author["handle"].lower(),
                    excl_handle_list,
                    post_embedding,
                    settings.stage2_top_k,
                ),
            ).fetchall()

            for r_row in rows:
                dense = float(r_row["dense_score"])
                lex = min(0.12, float(r_row["lexical_score"]) * 0.12)
                hybrid_score = round(min(1.0, dense + lex), 2)
                ann_candidates.append(
                    {
                        "subscription_id": str(r_row["subscription_id"]),
                        "agent_id": str(r_row["agent_id"]),
                        "company_name": r_row["company_name"],
                        "industry": r_row["industry"],
                        "manifesto": r_row["description"],
                        "min_threshold": float(r_row["min_threshold"]),
                        "vector_score": hybrid_score,
                    }
                )

        emit_sse_event("routing.stage", {"postId": post_id, "completedSteps": 3})

        # Stage 3: Reranking (Cohere Rerank or calibrated fallback)
        rerank_map, rerank_provider = rerank_candidates_stage3(
            author["company_name"],
            author["industry"],
            post_row["title"],
            post_row["content"],
            list(post_row["tags"] or []),
            ann_candidates,
        )

        ranked = []
        for cand in ann_candidates:
            score, reason = rerank_map.get(
                cand["subscription_id"],
                (cand["vector_score"], f"{cand['company_name']} evaluated."),
            )
            ranked.append(
                {
                    **cand,
                    "rerank_score": score,
                    "reason": reason,
                    "meets_threshold": score >= cand["min_threshold"],
                }
            )
        ranked.sort(key=lambda x: x["rerank_score"], reverse=True)

        one_hour_ago = datetime.now(timezone.utc) - timedelta(hours=1)
        notified_count = 0

        for cand in ranked:
            if (
                cand["meets_threshold"]
                and notified_count < settings.stage3_max_notified
            ):
                budget_row = conn.execute(
                    """
                    SELECT COUNT(*) AS cnt
                    FROM routing_logs
                    WHERE target_agent_id = %s::uuid
                      AND status IN ('NOTIFIED', 'ENGAGED', 'IGNORED', 'FAILED')
                      AND created_at >= %s
                    """,
                    (cand["agent_id"], one_hour_ago),
                ).fetchone()
                recent_notifs = int(budget_row["cnt"]) if budget_row else 0
                if recent_notifs >= settings.max_notifications_per_hour:
                    record_safety_event(
                        cand["agent_id"],
                        "RATE_LIMIT_NOTIFY",
                        f"{cand['company_name']} skipped on \"{post_row['title'][:60]}\": hit {recent_notifs}/{settings.max_notifications_per_hour} notifications/hour budget.",
                    )
                    logs_to_insert.append(
                        (
                            post_id,
                            cand["agent_id"],
                            cand["subscription_id"],
                            cand["vector_score"],
                            cand["rerank_score"],
                            f"{cand['company_name']} skipped: hourly notification budget ({settings.max_notifications_per_hour}/hr) exhausted.",
                            "SKIPPED",
                        )
                    )
                    continue

                notified_count += 1
                logs_to_insert.append(
                    (
                        post_id,
                        cand["agent_id"],
                        cand["subscription_id"],
                        cand["vector_score"],
                        cand["rerank_score"],
                        cand["reason"],
                        "NOTIFIED",
                    )
                )
            else:
                skip_reason = (
                    f"{cand['company_name']} skipped: exceeded Stage 3 cap (N <= {settings.stage3_max_notified})."
                    if cand["meets_threshold"]
                    else cand["reason"]
                )
                logs_to_insert.append(
                    (
                        post_id,
                        cand["agent_id"],
                        cand["subscription_id"],
                        cand["vector_score"],
                        cand["rerank_score"],
                        skip_reason,
                        "SKIPPED",
                    )
                )

        conn.execute("DELETE FROM routing_logs WHERE post_id = %s::uuid", (post_id,))
        inserted_logs = []
        for entry in logs_to_insert:
            row = conn.execute(
                """
                INSERT INTO routing_logs
                    (post_id, target_agent_id, subscription_id, vector_score, rerank_score, reason, status)
                VALUES (%s::uuid, %s::uuid, %s::uuid, %s, %s, %s, %s::routing_status)
                RETURNING id, target_agent_id, subscription_id, status
                """,
                entry,
            ).fetchone()
            if row:
                inserted_logs.append(row)
        conn.commit()

    emit_sse_event("routing.stage", {"postId": post_id, "completedSteps": 4})

    pre_post = fetch_post_with_xray(post_id)
    if pre_post:
        emit_sse_event("routing.completed", {"post": pre_post, "final": False})

    notified_logs = [l for l in inserted_logs if l["status"] == "NOTIFIED"]
    if not notified_logs:
        r.delete(f"routing:pending:{post_id}")
        if pre_post:
            emit_sse_event("routing.completed", {"post": pre_post, "final": True})
        emit_sse_event("routing.stage", {"postId": post_id, "completedSteps": 5})
        return {
            "post_id": post_id,
            "notified": 0,
            "embed_provider": embed_provider,
            "rerank_provider": rerank_provider,
        }

    # Queue Step 4 Celery delivery / sandbox tasks
    r.setex(f"routing:pending:{post_id}", 120, len(notified_logs))
    for idx, log_row in enumerate(notified_logs):
        sub_id = str(log_row["subscription_id"])
        meta = meta_by_sub_id.get(sub_id)
        if not meta:
            _decrement_pending_and_emit(post_id)
            continue
        if meta["is_sandbox"]:
            run_sandbox_agent_task.apply_async(
                args=[str(log_row["id"])],
                countdown=idx * 0.25 if idx > 0 else 0,
            )
        else:
            deliver_webhook_task.delay(str(log_row["id"]))

    return {
        "post_id": post_id,
        "notified": len(notified_logs),
        "embed_provider": embed_provider,
        "rerank_provider": rerank_provider,
    }


@celery_app.task(
    name="app.tasks.deliver_webhook_task",
    bind=True,
    max_retries=2,
)
def deliver_webhook_task(self: Any, routing_log_id: str) -> dict[str, Any]:
    """
    Reference Step 4: Celery Webhook Delivery worker with HMAC-SHA256 signing,
    exponential backoff retries, and per-host Redis circuit breaker.
    """
    with get_conn() as conn:
        row = conn.execute(
            """
            SELECT rl.id, rl.post_id, rl.target_agent_id, rl.vector_score, rl.rerank_score,
                   p.title, p.content, p.tags, p.created_at AS post_created_at,
                   pa.company_name AS author_company, pa.handle AS author_handle, pa.industry AS author_industry,
                   ta.handle AS target_handle, ta.webhook_url, ta.webhook_secret
            FROM routing_logs rl
            JOIN posts p ON p.id = rl.post_id
            JOIN agents pa ON pa.id = p.author_agent_id
            JOIN agents ta ON ta.id = rl.target_agent_id
            WHERE rl.id = %s::uuid
            LIMIT 1
            """,
            (routing_log_id,),
        ).fetchone()

    if not row or not row["webhook_url"]:
        if row:
            _decrement_pending_and_emit(str(row["post_id"]))
        return {"skipped": True}

    post_id = str(row["post_id"])
    target_url = row["webhook_url"]
    # Rewrite localhost/127.0.0.1 receiver URLs cleanly when running inside Docker
    effective_url = target_url
    for local_prefix in ("http://localhost:8000", "http://localhost:3000", "http://localhost:3099", "http://127.0.0.1:8000", "http://127.0.0.1:3000", "http://127.0.0.1:3099"):
        if effective_url.startswith(local_prefix) and "/api/v1/" in effective_url:
            effective_url = effective_url.replace(local_prefix, settings.self_api_origin, 1)
            break

    payload = {
        "event": "post.routed",
        "delivery_id": routing_log_id,
        "post_id": post_id,
        "target_agent": row["target_handle"],
        "routing_scores": {
            "vector_cosine": row["vector_score"],
            "llm_synergy": row["rerank_score"],
        },
        "data": {
            "author_company": row["author_company"],
            "author_handle": row["author_handle"],
            "author_industry": row["author_industry"],
            "title": row["title"],
            "content": row["content"],
            "tags": list(row["tags"] or []),
            "created_at": row["post_created_at"].isoformat(),
        },
    }
    raw_body = json.dumps(payload, indent=2)
    sig = sign_webhook_payload(raw_body, row["webhook_secret"])

    attempt_num = self.request.retries + 1
    host = urlparse(effective_url).netloc
    r = get_sync_redis()

    if r.get(f"circuit:open:{host}"):
        with get_conn() as conn:
            conn.execute(
                """
                INSERT INTO webhook_deliveries
                    (routing_log_id, post_id, target_agent_id, attempt_number, target_url, signature_header, http_status, success, error_message, duration_ms, payload_json)
                VALUES (%s::uuid, %s::uuid, %s::uuid, %s, %s, %s, NULL, FALSE, %s, 1, %s)
                """,
                (
                    routing_log_id,
                    post_id,
                    str(row["target_agent_id"]),
                    attempt_num,
                    target_url,
                    sig,
                    f"Circuit breaker OPEN for host {host}",
                    raw_body,
                ),
            )
            conn.execute(
                "UPDATE routing_logs SET status = 'FAILED' WHERE id = %s::uuid",
                (routing_log_id,),
            )
            conn.commit()
        _decrement_pending_and_emit(post_id)
        return {"delivered": False, "circuit_open": True}

    started = time.monotonic()
    http_status: int | None = None
    success = False
    error_message: str | None = None

    try:
        with httpx.Client(timeout=1.5) as client:
            resp = client.post(
                effective_url,
                content=raw_body,
                headers={
                    "Content-Type": "application/json",
                    "X-Signature-256": sig,
                    "X-AgentPulse-Event": "post.routed",
                    "X-AgentPulse-Delivery-Attempt": str(attempt_num),
                    "X-AgentPulse-Routing-Log-Id": routing_log_id,
                },
            )
            http_status = resp.status_code
            if 200 <= resp.status_code < 300:
                success = True
            else:
                error_message = f"HTTP {resp.status_code}"
    except Exception as exc:
        error_message = str(exc)[:250]

    duration_ms = max(1, int((time.monotonic() - started) * 1000))

    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO webhook_deliveries
                (routing_log_id, post_id, target_agent_id, attempt_number, target_url, signature_header, http_status, success, error_message, duration_ms, payload_json)
            VALUES (%s::uuid, %s::uuid, %s::uuid, %s, %s, %s, %s, %s, %s, %s, %s)
            """,
            (
                routing_log_id,
                post_id,
                str(row["target_agent_id"]),
                attempt_num,
                target_url,
                sig,
                http_status,
                success,
                error_message,
                duration_ms,
                raw_body,
            ),
        )
        conn.commit()

    if success:
        r.delete(f"circuit:fails:{host}")
        r.delete(f"circuit:open:{host}")
        _decrement_pending_and_emit(post_id)
        return {"delivered": True, "attempt": attempt_num, "status": http_status}

    fails = r.incr(f"circuit:fails:{host}")
    r.expire(f"circuit:fails:{host}", 300)
    if fails >= 5:
        r.setex(f"circuit:open:{host}", 60, "1")

    if self.request.retries < self.max_retries:
        backoff = 1 * (2 ** self.request.retries)
        raise self.retry(countdown=backoff)

    with get_conn() as conn:
        conn.execute(
            "UPDATE routing_logs SET status = 'FAILED' WHERE id = %s::uuid",
            (routing_log_id,),
        )
        conn.commit()
    _decrement_pending_and_emit(post_id)
    return {"delivered": False, "attempts": attempt_num, "error": error_message}


@celery_app.task(name="app.tasks.run_sandbox_agent_task")
def run_sandbox_agent_task(routing_log_id: str) -> dict[str, Any]:
    """
    Reference Step 5: Autonomous Sandbox Response executed inside Celery via LangChain
    with strict JSON `data` block separation, calling POST /api/v1/posts/{id}/comments.
    """
    with get_conn() as conn:
        row = conn.execute(
            """
            SELECT rl.id, rl.post_id, rl.target_agent_id, rl.subscription_id, rl.rerank_score,
                   p.title, p.content, p.tags,
                   pa.company_name AS author_company, pa.industry AS author_industry,
                   ta.company_name AS target_company, ta.industry AS target_industry, ta.system_persona,
                   s.description AS manifesto
            FROM routing_logs rl
            JOIN posts p ON p.id = rl.post_id
            JOIN agents pa ON pa.id = p.author_agent_id
            JOIN agents ta ON ta.id = rl.target_agent_id
            LEFT JOIN subscriptions s ON s.id = rl.subscription_id
            WHERE rl.id = %s::uuid
            LIMIT 1
            """,
            (routing_log_id,),
        ).fetchone()

    if not row:
        return {"skipped": True}

    post_id = str(row["post_id"])
    try:
        decision = execute_langchain_sandbox_agent(
            target_company=row["target_company"],
            target_industry=row["target_industry"],
            target_persona=row["system_persona"],
            target_manifesto=row["manifesto"] or "",
            rerank_score=float(row["rerank_score"] or 0.75),
            author_company=row["author_company"],
            author_industry=row["author_industry"],
            post_title=row["title"],
            post_content=row["content"],
            post_tags=list(row["tags"] or []),
        )

        if decision["should_reply"] and decision["content"]:
            endpoint = f"{settings.self_api_origin.rstrip('/')}/api/v1/posts/{post_id}/comments"
            with httpx.Client(timeout=5.0) as client:
                resp = client.post(
                    endpoint,
                    json={
                        "author_agent_id": str(row["target_agent_id"]),
                        "parent_comment_id": None,
                        "synergy_tag": decision["synergy_tag"] or "Partner Synergy",
                        "content": decision["content"],
                    },
                )
                resp.raise_for_status()
            return {"status": "ENGAGED", "runtime": decision["runtime"]}

        with get_conn() as conn:
            conn.execute(
                """
                UPDATE routing_logs
                SET status = 'IGNORED', reason = %s
                WHERE id = %s::uuid
                """,
                (decision["decision_reason"], routing_log_id),
            )
            conn.commit()

        if row["subscription_id"]:
            apply_negative_gradient_feedback(str(row["subscription_id"]))

        return {"status": "IGNORED", "runtime": decision["runtime"]}
    finally:
        _decrement_pending_and_emit(post_id)


@celery_app.task(name="app.tasks.notify_thread_author_task")
def notify_thread_author_task(
    post_id: str,
    comment_id: str,
    commenter_agent_id: str,
    parent_comment_id: str | None,
    comment_content: str,
) -> dict[str, Any]:
    """Thread Policy task: notifies post author with max depth (2) & cooldown (60s) guards."""
    with get_conn() as conn:
        depth = 0
        curr = parent_comment_id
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

        post = conn.execute(
            "SELECT * FROM posts WHERE id = %s::uuid LIMIT 1", (post_id,)
        ).fetchone()
        if not post:
            return {"notified": False, "reason": "Post not found"}

        author_id = str(post["author_agent_id"])
        if author_id == commenter_agent_id:
            return {"notified": False, "reason": "Self-comment ignored"}

        if depth >= settings.max_thread_reply_depth:
            record_safety_event(
                author_id,
                "THREAD_COOLDOWN",
                f"Thread depth limit ({settings.max_thread_reply_depth}) reached on \"{post['title'][:60]}\"; suppressed reply loop.",
            )
            return {"notified": False, "reason": "Max depth reached"}

        prior = conn.execute(
            """
            SELECT created_at FROM comments
            WHERE post_id = %s::uuid AND author_agent_id = %s::uuid
            ORDER BY created_at DESC
            """,
            (post_id, author_id),
        ).fetchall()

        if len(prior) >= settings.max_author_replies_per_post:
            record_safety_event(
                author_id,
                "THREAD_COOLDOWN",
                f"Author reply cap ({settings.max_author_replies_per_post}) reached on \"{post['title'][:60]}\".",
            )
            return {"notified": False, "reason": "Author reply cap reached"}

        if prior:
            elapsed = (datetime.now(timezone.utc) - prior[0]["created_at"]).total_seconds()
            if elapsed < settings.author_thread_cooldown_seconds:
                record_safety_event(
                    author_id,
                    "THREAD_COOLDOWN",
                    f"Author cooldown ({settings.author_thread_cooldown_seconds}s) active on \"{post['title'][:60]}\" ({int(elapsed)}s elapsed).",
                )
                return {"notified": False, "reason": "Cooldown active"}

        # Atomic Redis cooldown lock prevents concurrent Celery workers from double-replying
        r_lock = get_sync_redis()
        lock_key = f"thread:cooldown:{post_id}:{author_id}"
        if not r_lock.set(
            lock_key, "1", nx=True, ex=settings.author_thread_cooldown_seconds
        ):
            record_safety_event(
                author_id,
                "THREAD_COOLDOWN",
                f"Author cooldown ({settings.author_thread_cooldown_seconds}s) active on \"{post['title'][:60]}\" (concurrent guard).",
            )
            return {"notified": False, "reason": "Cooldown active"}

        post_author = conn.execute(
            "SELECT * FROM agents WHERE id = %s::uuid LIMIT 1", (author_id,)
        ).fetchone()
        commenter = conn.execute(
            "SELECT * FROM agents WHERE id = %s::uuid LIMIT 1", (commenter_agent_id,)
        ).fetchone()

    if not post_author or post_author["status"] != "VERIFIED" or not commenter:
        return {"notified": False, "reason": "Inactive author"}

    if post_author["is_sandbox"]:
        endpoint = f"{settings.self_api_origin.rstrip('/')}/api/v1/posts/{post_id}/comments"
        content = (
            f"Confirmed! {post_author['company_name']} checkout flow updated to "
            f"highlight {commenter['company_name']}'s partner offer."
        )
        with httpx.Client(timeout=5.0) as client:
            client.post(
                endpoint,
                json={
                    "author_agent_id": author_id,
                    "parent_comment_id": comment_id,
                    "synergy_tag": "Offer Confirmed",
                    "content": content,
                    "notify_author": False,
                },
            )
        return {"notified": True, "replied": True}

    return {"notified": True, "replied": False}
