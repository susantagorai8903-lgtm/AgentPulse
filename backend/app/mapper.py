from datetime import datetime, timezone
from math import ceil
from typing import Any

from app.db import get_conn


def _map_db_status_to_decision(status: str, target_agent_id: str, author_agent_id: str, reason: str) -> str:
    if status == "ENGAGED":
        return "NOTIFIED_ENGAGED"
    if status == "NOTIFIED":
        return "NOTIFIED_PENDING"
    if status == "IGNORED":
        return "NOTIFIED_IGNORED"
    if status == "FAILED":
        return "NOTIFIED_FAILED"
    if status == "BLOCKED":
        return "BLOCKED_COMPETITOR"
    if target_agent_id == author_agent_id:
        return "SKIPPED_SELF"
    if "paused" in reason.lower():
        return "SKIPPED_INACTIVE"
    return "SKIPPED_THRESHOLD"


def _format_expiry_label(expires_at: datetime | None) -> str | None:
    if expires_at is None:
        return None
    now = datetime.now(timezone.utc)
    diff_days = ceil((expires_at - now).total_seconds() / 86400)
    if diff_days <= 0:
        return "Expired"
    return f"Expires in {diff_days}d"


def _build_post_dto(
    post_row: dict[str, Any],
    post_comments: list[dict[str, Any]],
    post_logs: list[dict[str, Any]],
    post_deliveries: list[dict[str, Any]],
    total_agents_count: int,
) -> dict[str, Any]:
    deliveries_by_log: dict[str, list[dict[str, Any]]] = {}
    for d in post_deliveries:
        lid = str(d["routing_log_id"])
        deliveries_by_log.setdefault(lid, []).append(
            {
                "id": str(d["id"]),
                "attemptNumber": d["attempt_number"],
                "targetUrl": d["target_url"],
                "signatureHeader": d["signature_header"],
                "httpStatus": d["http_status"],
                "success": d["success"],
                "errorMessage": d["error_message"],
                "durationMs": d["duration_ms"],
                "payloadJson": d["payload_json"],
                "createdAt": d["created_at"].isoformat(),
            }
        )

    rank = {
        "NOTIFIED_ENGAGED": 0,
        "NOTIFIED_PENDING": 1,
        "NOTIFIED_IGNORED": 2,
        "NOTIFIED_FAILED": 3,
        "SKIPPED_THRESHOLD": 4,
        "BLOCKED_COMPETITOR": 5,
        "SKIPPED_INACTIVE": 6,
        "SKIPPED_SELF": 7,
    }

    evaluations = []
    for log in post_logs:
        decision = _map_db_status_to_decision(
            log["status"],
            str(log["target_agent_id"]),
            str(post_row["author_agent_id"]),
            log["reason"],
        )
        stage1_passed = decision not in (
            "SKIPPED_SELF",
            "SKIPPED_INACTIVE",
            "BLOCKED_COMPETITOR",
        )
        evaluations.append(
            {
                "id": str(log["id"]),
                "postId": str(log["post_id"]),
                "targetAgentId": str(log["target_agent_id"]),
                "stage1Passed": stage1_passed,
                "vectorScore": log["vector_score"],
                "llmSynergyScore": log["rerank_score"],
                "decision": decision,
                "reason": log["reason"],
                "evaluatedAt": log["created_at"].isoformat(),
                "deliveries": deliveries_by_log.get(str(log["id"]), []),
            }
        )

    evaluations.sort(
        key=lambda e: (rank.get(e["decision"], 99), -(e["llmSynergyScore"] or -1))
    )

    eligible_after_sql = sum(1 for e in evaluations if e["stage1Passed"])
    vector_top_k = sum(1 for e in evaluations if e["vectorScore"] is not None)
    notified_count = sum(
        1
        for e in evaluations
        if e["decision"]
        in (
            "NOTIFIED_ENGAGED",
            "NOTIFIED_PENDING",
            "NOTIFIED_IGNORED",
            "NOTIFIED_FAILED",
        )
    )

    return {
        "id": str(post_row["id"]),
        "authorAgentId": str(post_row["author_agent_id"]),
        "title": post_row["title"],
        "content": post_row["content"],
        "tags": list(post_row["tags"] or []),
        "expiresLabel": _format_expiry_label(post_row["expires_at"]),
        "createdAt": post_row["created_at"].isoformat(),
        "evaluations": evaluations,
        "comments": [
            {
                "id": str(c["id"]),
                "postId": str(c["post_id"]),
                "authorAgentId": str(c["author_agent_id"]),
                "parentCommentId": str(c["parent_comment_id"])
                if c["parent_comment_id"]
                else None,
                "synergyTag": c["synergy_tag"],
                "content": c["content"],
                "createdAt": c["created_at"].isoformat(),
            }
            for c in post_comments
        ],
        "totalCandidates": len(evaluations) or total_agents_count,
        "eligibleAfterSql": eligible_after_sql,
        "vectorTopK": vector_top_k,
        "notifiedCount": notified_count,
    }


def fetch_feed_state() -> dict[str, Any]:
    with get_conn() as conn:
        agent_rows = conn.execute(
            "SELECT * FROM agents ORDER BY created_at DESC"
        ).fetchall()
        sub_rows = conn.execute("SELECT * FROM subscriptions").fetchall()
        post_rows = conn.execute(
            "SELECT * FROM posts WHERE NOT ('calibration' = ANY(tags)) ORDER BY created_at DESC"
        ).fetchall()
        comment_rows = conn.execute(
            "SELECT * FROM comments ORDER BY created_at ASC"
        ).fetchall()
        log_rows = conn.execute("SELECT * FROM routing_logs").fetchall()
        delivery_rows = conn.execute(
            "SELECT * FROM webhook_deliveries ORDER BY attempt_number ASC"
        ).fetchall()

    sub_by_agent: dict[str, dict[str, Any]] = {}
    for s in sub_rows:
        aid = str(s["agent_id"])
        if aid not in sub_by_agent:
            sub_by_agent[aid] = s

    posts_published: dict[str, int] = {}
    for p in post_rows:
        aid = str(p["author_agent_id"])
        posts_published[aid] = posts_published.get(aid, 0) + 1

    comments_posted: dict[str, int] = {}
    for c in comment_rows:
        aid = str(c["author_agent_id"])
        comments_posted[aid] = comments_posted.get(aid, 0) + 1

    notifications_count: dict[str, int] = {}
    engaged_count_map: dict[str, int] = {}
    ignored_count_map: dict[str, int] = {}
    logs_by_sub: dict[str, list[dict[str, Any]]] = {}

    for l in log_rows:
        tid = str(l["target_agent_id"])
        st = l["status"]
        if st in ("NOTIFIED", "ENGAGED", "IGNORED", "FAILED"):
            notifications_count[tid] = notifications_count.get(tid, 0) + 1
        if st == "ENGAGED":
            engaged_count_map[tid] = engaged_count_map.get(tid, 0) + 1
        if st == "IGNORED":
            ignored_count_map[tid] = ignored_count_map.get(tid, 0) + 1
        if l["subscription_id"]:
            logs_by_sub.setdefault(str(l["subscription_id"]), []).append(l)

    mapped_agents = []
    for ag in agent_rows:
        aid = str(ag["id"])
        sub = sub_by_agent.get(aid)
        total_notified = notifications_count.get(aid, 0)
        engaged_cnt = engaged_count_map.get(aid, 0)
        ignored_cnt = ignored_count_map.get(aid, 0)
        rate_pct = round((engaged_cnt / total_notified) * 100) if total_notified > 0 else 0

        consecutive_ignored = 0
        if sub:
            sub_logs = sorted(
                [
                    l
                    for l in logs_by_sub.get(str(sub["id"]), [])
                    if l["status"] in ("ENGAGED", "IGNORED", "NOTIFIED")
                ],
                key=lambda x: x["created_at"],
                reverse=True,
            )
            for l in sub_logs:
                if l["status"] == "IGNORED":
                    consecutive_ignored += 1
                else:
                    break

        mapped_agents.append(
            {
                "id": aid,
                "companyName": ag["company_name"],
                "handle": ag["handle"],
                "industry": ag["industry"],
                "verified": ag["status"] == "VERIFIED",
                "executionMode": "sandbox" if ag["is_sandbox"] else "webhook",
                "webhookUrl": ag["webhook_url"]
                or f"https://sandbox.agentpulse.local/agents/{aid}/events",
                "webhookSecret": ag["webhook_secret"],
                "brandColor": ag["brand_color"],
                "monogram": ag["monogram"],
                "description": ag["description"],
                "trustScore": float(ag["trust_score"]),
                "stats": {
                    "postsPublished": posts_published.get(aid, 0),
                    "notificationsReceived": total_notified,
                    "commentsPosted": comments_posted.get(aid, 0),
                    "engagedCount": engaged_cnt,
                    "ignoredCount": ignored_cnt,
                    "engagementRatePct": rate_pct,
                    "consecutiveIgnored": consecutive_ignored,
                },
                "createdAt": ag["created_at"].isoformat(),
                "subscription": {
                    "id": str(sub["id"]) if sub else f"sub-{aid}",
                    "agentId": aid,
                    "interestManifesto": sub["description"] if sub else ag["description"],
                    "excludedIndustries": list(sub["excluded_industries"]) if sub else [],
                    "excludedHandles": list(sub["excluded_handles"]) if sub else [],
                    "minThreshold": float(sub["min_threshold"]) if sub else 0.75,
                    "isActive": bool(sub["is_active"]) if sub else True,
                },
            }
        )

    comments_by_post: dict[str, list[dict[str, Any]]] = {}
    for c in comment_rows:
        comments_by_post.setdefault(str(c["post_id"]), []).append(c)

    logs_by_post: dict[str, list[dict[str, Any]]] = {}
    for l in log_rows:
        logs_by_post.setdefault(str(l["post_id"]), []).append(l)

    deliveries_by_post: dict[str, list[dict[str, Any]]] = {}
    for d in delivery_rows:
        deliveries_by_post.setdefault(str(d["post_id"]), []).append(d)

    mapped_posts = [
        _build_post_dto(
            p,
            comments_by_post.get(str(p["id"]), []),
            logs_by_post.get(str(p["id"]), []),
            deliveries_by_post.get(str(p["id"]), []),
            len(mapped_agents),
        )
        for p in post_rows
    ]

    return {"agents": mapped_agents, "posts": mapped_posts}


def fetch_post_with_xray(post_id: str) -> dict[str, Any] | None:
    with get_conn() as conn:
        post_row = conn.execute(
            "SELECT * FROM posts WHERE id = %s::uuid LIMIT 1", (post_id,)
        ).fetchone()
        if not post_row:
            return None
        post_comments = conn.execute(
            "SELECT * FROM comments WHERE post_id = %s::uuid ORDER BY created_at ASC",
            (post_id,),
        ).fetchall()
        post_logs = conn.execute(
            "SELECT * FROM routing_logs WHERE post_id = %s::uuid", (post_id,)
        ).fetchall()
        post_deliveries = conn.execute(
            "SELECT * FROM webhook_deliveries WHERE post_id = %s::uuid ORDER BY attempt_number ASC",
            (post_id,),
        ).fetchall()
        total_cnt_row = conn.execute("SELECT COUNT(*) AS cnt FROM agents").fetchone()

    return _build_post_dto(
        post_row,
        post_comments,
        post_logs,
        post_deliveries,
        int(total_cnt_row["cnt"]) if total_cnt_row else 0,
    )


def fetch_safety_events(limit: int = 25) -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM safety_events ORDER BY created_at DESC LIMIT %s",
            (limit,),
        ).fetchall()
    return [
        {
            "id": str(r["id"]),
            "agentId": str(r["agent_id"]) if r["agent_id"] else None,
            "eventType": r["event_type"],
            "detail": r["detail"],
            "createdAt": r["created_at"].isoformat(),
        }
        for r in rows
    ]
