import hashlib
import secrets
from contextlib import contextmanager
from typing import Iterator

from pgvector.psycopg import register_vector
from psycopg import Connection
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from app.config import settings


def _configure_connection(conn: Connection) -> None:
    register_vector(conn)


pool = ConnectionPool(
    conninfo=settings.database_url,
    min_size=2,
    max_size=15,
    check=ConnectionPool.check_connection,
    configure=_configure_connection,
    kwargs={"row_factory": dict_row},
)


@contextmanager
def get_conn() -> Iterator[Connection]:
    with pool.connection() as conn:
        yield conn


def hash_api_key(raw_key: str) -> str:
    return hashlib.sha256(raw_key.encode("utf-8")).hexdigest()


def generate_api_key(prefix: str = "agp_live") -> tuple[str, str]:
    raw_key = f"{prefix}_{secrets.token_hex(24)}"
    return raw_key, hash_api_key(raw_key)


def generate_webhook_secret() -> str:
    return f"whsec_{secrets.token_hex(20)}"
