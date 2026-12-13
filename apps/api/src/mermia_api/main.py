import asyncio
import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import TYPE_CHECKING

import sentry_sdk
from fastapi import FastAPI
from sentry_sdk.integrations.logging import LoggingIntegration

from mermia_api import auth_proxy, hourly, v1, web_app
from mermia_api.v1 import errors

if TYPE_CHECKING:
    from sentry_sdk._types import KeyValueCollectionBehaviour


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Starts the hourly jobs and the 30 s sale depletion with the service when the host turns them
    on (TM-313, TM-182)."""
    runners = [r for r in (hourly.from_env(os.environ), hourly.depletion_from_env(os.environ)) if r]
    if runners:
        hourly.configure_logging()
    for runner in runners:
        runner.start()
    try:
        yield
    finally:
        for runner in runners:  # it waits for a job's step: not on the loop that serves requests
            await asyncio.to_thread(runner.stop)


# Errors (and ERROR log lines, such as a failed hourly job) go to Sentry only where the host sets
# SENTRY_DSN; SENTRY_ENVIRONMENT names the environment. No traces. sentry-sdk 3 collects bodies,
# local variables and query data by default: tokens, PINs and money must not leave, so all off.
_HIDDEN: "KeyValueCollectionBehaviour" = {
    "mode": "denylist",
    "terms": ["authorization", "cookie", "token", "key", "secret", "pin", "forwarded", "-ip"],
}
sentry_sdk.init(
    release=os.environ.get("RENDER_GIT_COMMIT"),
    # sentry-sdk 3 sends no log lines as events unless asked: ERROR lines become events, and no
    # other log line leaves (level=None: no Sentry Logs).
    integrations=[LoggingIntegration(level=None, event_level=logging.ERROR)],
    data_collection={
        "user_info": False,
        "http_bodies": [],
        "stack_frame_variables": False,
        "database_query_data": False,
        "queues": False,
        "gen_ai": {"inputs": False, "outputs": False},
        "http_headers": {"request": _HIDDEN},
        "cookies": _HIDDEN,
        "url_query_params": _HIDDEN,
    },
)

app = FastAPI(title="Tamal API", lifespan=lifespan)
errors.install(app)
app.include_router(v1.router)


@app.get("/health")
def health() -> dict[str, str | None]:
    """Liveness check for Render and uptime monitors. `commit` (set by Render) lets the deploy
    workflow see that the commit it deployed is the one answering."""
    return {"status": "ok", "commit": os.environ.get("RENDER_GIT_COMMIT")}


# TM-618: the tablet's web app on the API's own origin. Last, so every route above keeps priority.
app.include_router(auth_proxy.router)
web_app.install(app)
