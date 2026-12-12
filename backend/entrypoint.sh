#!/usr/bin/env sh
set -eu

PORT_NUM="${PORT:-8000}"

if [ "${AUTO_INIT_DB:-false}" = "true" ]; then
  echo "[entrypoint] Running idempotent database bootstrap..."
  python -m app.bootstrap
fi

if [ "$#" -gt 0 ]; then
  exec "$@"
fi

if [ "${RUN_ALL_IN_ONE:-false}" = "true" ]; then
  export SELF_API_ORIGIN="${SELF_API_ORIGIN:-http://127.0.0.1:${PORT_NUM}}"
  echo "[entrypoint] Starting stream-consumer, celery-worker, and FastAPI on port ${PORT_NUM}..."

  python -m app.stream_consumer &
  CONSUMER_PID=$!

  celery -A app.celery_app worker --loglevel=info --concurrency="${CELERY_CONCURRENCY:-2}" &
  CELERY_PID=$!

  cleanup() {
    kill "$CONSUMER_PID" "$CELERY_PID" 2>/dev/null || true
  }
  trap cleanup INT TERM EXIT

  uvicorn app.main:app --host 0.0.0.0 --port "${PORT_NUM}"
else
  exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT_NUM}"
fi
