"""Celery worker + beat (used when REDIS_URL is set).

Run:  celery -A app.celery_app worker -B --loglevel=info --concurrency=4
"""
import asyncio
import logging

import redis
from celery import Celery

from .config import settings
from .services import engine as send_engine
from .services.importer import run_import

log = logging.getLogger("outreach.celery")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

BROKER = settings.REDIS_URL or "redis://localhost:6379/0"
ENGINE_LOCK = "outreach:engine-lock"

celery = Celery("outreach", broker=BROKER)
celery.conf.update(
    task_ignore_result=True,
    worker_prefetch_multiplier=1,
    broker_connection_retry_on_startup=True,
    timezone="UTC",
    beat_schedule={
        "engine-tick": {
            "task": "outreach.engine_tick",
            "schedule": settings.ENGINE_TICK_SECONDS,
            "options": {"expires": max(settings.ENGINE_TICK_SECONDS * 2, 5)},
        }
    },
)

_loop: asyncio.AbstractEventLoop | None = None


def _run(coro):
    """Each worker process keeps one event loop so pooled DB connections stay valid."""
    global _loop
    if _loop is None or _loop.is_closed():
        _loop = asyncio.new_event_loop()
    return _loop.run_until_complete(coro)


@celery.task(name="outreach.engine_tick")
def engine_tick() -> int:
    r = redis.Redis.from_url(BROKER)
    # Only one dispatcher may run at a time; the TTL frees the lock if a worker dies mid-tick.
    if not r.set(ENGINE_LOCK, "1", nx=True, ex=600):
        return 0
    try:
        return _run(send_engine.tick())
    finally:
        r.delete(ENGINE_LOCK)


@celery.task(name="outreach.run_import")
def import_task(job_id: int) -> None:
    _run(run_import(job_id))
