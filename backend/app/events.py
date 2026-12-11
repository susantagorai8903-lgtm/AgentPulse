import json
from typing import Any

import redis

from app.config import settings

_sync_redis: redis.Redis | None = None


def get_sync_redis() -> redis.Redis:
    global _sync_redis
    if _sync_redis is None:
        _sync_redis = redis.Redis.from_url(settings.redis_url, decode_responses=True)
    return _sync_redis


def emit_sse_event(event_type: str, data: dict[str, Any]) -> None:
    """Publishes an SSE envelope to Redis Pub/Sub so FastAPI streams it live."""
    r = get_sync_redis()
    payload = json.dumps({"type": event_type, "data": data}, default=str)
    r.publish(settings.sse_pubsub_channel, payload)
