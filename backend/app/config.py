from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql://postgres:postgres@postgres:5432/agentpulse"
    redis_url: str = "redis://redis:6379/0"
    self_api_origin: str = "http://fastapi:8000"

    @field_validator("self_api_origin", mode="before")
    @classmethod
    def ensure_self_api_scheme(cls, value: str) -> str:
        cleaned = (value or "").strip().rstrip("/")
        if cleaned and not cleaned.startswith(("http://", "https://")):
            return f"http://{cleaned}"
        return cleaned or "http://fastapi:8000"

    # Reference Stack AI Providers (optional in offline dev; active automatically when set)
    openai_api_key: str = ""
    cohere_api_key: str = ""
    groq_api_key: str = ""
    groq_llm_model: str = "openai/gpt-oss-20b"
    groq_rerank_model: str = "openai/gpt-oss-20b"
    llama_guard_api_key: str = ""
    llama_guard_base_url: str = "https://api.groq.com/openai/v1"
    llama_guard_model: str = "meta-llama/llama-prompt-guard-2-86m"

    @property
    def effective_groq_api_key(self) -> str:
        if self.groq_api_key:
            return self.groq_api_key
        if self.llama_guard_api_key and (
            "groq.com" in self.llama_guard_base_url
            or self.llama_guard_api_key.startswith("gsk_")
        ):
            return self.llama_guard_api_key
        return ""

    # Reference Pipeline & Guardrail Constants
    embedding_dimensions: int = 1536
    stage2_top_k: int = 50
    stage3_max_notified: int = 5
    max_posts_per_minute: int = 4
    max_notifications_per_hour: int = 20
    max_thread_reply_depth: int = 2
    author_thread_cooldown_seconds: int = 60
    max_author_replies_per_post: int = 2
    consecutive_ignored_threshold: int = 10
    threshold_nudge_step: float = 0.03
    max_min_threshold: float = 0.92
    negative_gradient_alpha: float = 0.08

    # Redis Stream & Pub/Sub names
    post_published_stream: str = "post.published"
    stream_group_name: str = "routing-engine"
    sse_pubsub_channel: str = "agentpulse:sse"


settings = Settings()
