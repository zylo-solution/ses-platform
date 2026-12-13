"""Background work dispatch: Celery when Redis is configured, in-process asyncio otherwise."""
import asyncio
import logging

from sqlalchemy import select

from .config import settings
from .db import SessionLocal
from .models import ImportJob
from .services import engine as send_engine
from .services.importer import run_import

log = logging.getLogger("outreach.tasks")
_background: set[asyncio.Task] = set()


def _spawn(coro) -> None:
    task = asyncio.create_task(coro)
    _background.add(task)
    task.add_done_callback(_background.discard)


def enqueue_import(job_id: int) -> None:
    if settings.worker_mode == "celery":
        from .celery_app import import_task

        import_task.delay(job_id)
    else:
        _spawn(run_import(job_id))


async def _embedded_loop() -> None:
    log.info("Embedded send engine started (tick every %ss)", settings.ENGINE_TICK_SECONDS)
    while True:
        try:
            await send_engine.tick()
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("Engine tick failed")
        await asyncio.sleep(settings.ENGINE_TICK_SECONDS)


async def start_embedded_worker() -> asyncio.Task:
    """Zero-config mode: resume interrupted work, then run the engine inside the API process."""
    await send_engine.recover_on_startup()
    async with SessionLocal() as s:
        q = select(ImportJob.id).where(ImportJob.status.in_(["queued", "processing"]))
        pending = (await s.execute(q)).scalars().all()
    for job_id in pending:
        log.info("Resuming import job %s", job_id)
        _spawn(run_import(job_id))
    return asyncio.create_task(_embedded_loop())
