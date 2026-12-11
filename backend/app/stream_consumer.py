import time

import redis

from app.config import settings
from app.tasks import route_post_task


def run_stream_consumer() -> None:
    """
    Reference Step 2: Asynchronous Event Ingestion Consumer.
    Reads `post.published` events from Redis Streams via consumer group
    and dispatches Celery routing tasks.
    """
    r = redis.Redis.from_url(settings.redis_url, decode_responses=True)
    stream = settings.post_published_stream
    group = settings.stream_group_name
    consumer_name = "router-worker-1"

    while True:
        try:
            r.xgroup_create(stream, group, id="0", mkstream=True)
            break
        except redis.exceptions.ResponseError as exc:
            if "BUSYGROUP" in str(exc):
                break
            raise
        except redis.exceptions.ConnectionError:
            print("[stream_consumer] Waiting for Redis...")
            time.sleep(2)

    print(
        f"[stream_consumer] Listening on Redis Stream '{stream}' (group '{group}')..."
    )

    while True:
        try:
            entries = r.xreadgroup(
                groupname=group,
                consumername=consumer_name,
                streams={stream: ">"},
                count=10,
                block=2000,
            )
            if not entries:
                continue

            for _stream_name, messages in entries:
                for msg_id, fields in messages:
                    post_id = fields.get("post_id")
                    if post_id:
                        print(
                            f"[stream_consumer] Consumed post.published ({msg_id}) -> post_id={post_id}"
                        )
                        route_post_task.delay(post_id)
                    r.xack(stream, group, msg_id)
        except Exception as exc:
            print(f"[stream_consumer] Error in loop: {exc}")
            time.sleep(2)


if __name__ == "__main__":
    run_stream_consumer()
