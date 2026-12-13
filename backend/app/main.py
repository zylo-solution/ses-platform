import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .config import settings
from .db import init_db
from .routers import analytics, campaigns, leads, public, senders, system

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("outreach")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await init_db()
    worker: asyncio.Task | None = None
    if settings.worker_mode == "embedded":
        from .tasks import start_embedded_worker

        worker = await start_embedded_worker()
    else:
        log.info("Celery mode: campaigns are sent by the Celery worker (REDIS_URL is set)")
    if not settings.ADMIN_PASSWORD:
        log.warning("ADMIN_PASSWORD is empty: the dashboard API is open. Set it before exposing this server.")
    yield
    if worker:
        worker.cancel()
        try:
            await worker
        except asyncio.CancelledError:
            pass


app = FastAPI(title="SES Outreach", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition"],
)

for module in (system, senders, leads, campaigns, analytics, public):
    app.include_router(module.router)
