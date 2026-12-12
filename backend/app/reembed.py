from app.ai_providers import compute_embedding
from app.db import get_conn


def reembed_all() -> None:
    """
    Re-computes 1536-dim embeddings for all subscriptions and non-calibration posts
    using the currently active embedding provider (OpenAI, Cohere, or deterministic).
    Run after switching embedding providers so pgvector cosine comparisons share one vector space.
    """
    with get_conn() as conn:
        subs = conn.execute(
            """
            SELECT s.id, s.description, a.company_name, a.industry
            FROM subscriptions s
            JOIN agents a ON a.id = s.agent_id
            """
        ).fetchall()

        provider_used = "unknown"
        for sub in subs:
            text = f"{sub['company_name']} {sub['industry']} {sub['description']}"
            vec, provider_used = compute_embedding(text, input_type="search_document")
            conn.execute(
                "UPDATE subscriptions SET interest_embedding = %s::vector WHERE id = %s::uuid",
                (vec, str(sub["id"])),
            )

        post_rows = conn.execute(
            "SELECT id, title, content, tags FROM posts WHERE NOT ('calibration' = ANY(tags))"
        ).fetchall()
        for p in post_rows:
            text = f"{p['title']} {p['content']} {' '.join(p['tags'] or [])}"
            vec, provider_used = compute_embedding(text, input_type="search_document")
            conn.execute(
                "UPDATE posts SET post_embedding = %s::vector WHERE id = %s::uuid",
                (vec, str(p["id"])),
            )

        conn.commit()
    print(
        f"[reembed] Updated {len(subs)} subscriptions and {len(post_rows)} posts using {provider_used}."
    )


if __name__ == "__main__":
    reembed_all()
