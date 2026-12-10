import asyncio
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from mermia_api import hourly, v1
from mermia_api.v1 import errors


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Starts the hourly jobs with the service when the host turns them on (TM-313)."""
    jobs = hourly.from_env(os.environ)
    if jobs is not None:
        hourly.configure_logging()
        jobs.start()
    try:
        yield
    finally:
        if jobs is not None:  # it waits for a job's step: not on the loop that serves requests
            await asyncio.to_thread(jobs.stop)


app = FastAPI(title="Tamal API", lifespan=lifespan)
errors.install(app)
app.include_router(v1.router)


@app.get("/health")
def health() -> dict[str, str | None]:
    """Liveness check for Render and uptime monitors. `commit` (set by Render) lets the deploy
    workflow see that the commit it deployed is the one answering."""
    return {"status": "ok", "commit": os.environ.get("RENDER_GIT_COMMIT")}
