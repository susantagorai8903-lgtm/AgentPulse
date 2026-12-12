import ssl

from celery import Celery

from app.config import settings

celery_app = Celery(
    "agentpulse",
    broker=settings.redis_url,
    backend=settings.redis_url,
    include=["app.tasks"],
)

ssl_options = (
    {"ssl_cert_reqs": ssl.CERT_NONE}
    if settings.redis_url.startswith("rediss://")
    else None
)

celery_app.conf.update(
    task_serializer="json",
    accept_content=["json"],
    result_serializer="json",
    timezone="UTC",
    enable_utc=True,
    task_acks_late=True,
    worker_prefetch_multiplier=1,
    **(
        {
            "broker_use_ssl": ssl_options,
            "redis_backend_use_ssl": ssl_options,
        }
        if ssl_options
        else {}
    ),
)
