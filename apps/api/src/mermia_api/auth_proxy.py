"""TM-618: the manager's password sign-in, passed through to Supabase Auth.

The hosted app calls `POST /auth/v1/token?grant_type=password` on its own origin (the same path
the dev server passes through, so the app's code is one for both). This route adds the project's
public key (`TAMAL_SUPABASE_ANON_KEY`, never in the page) and sends the call to
`TAMAL_SUPABASE_URL`.

What it is not: an open proxy. Only that one call, only `{email, password}` (sizes capped), and
the answer is cut down to `access_token`, `expires_in` and `refresh_token`: the page's own
session and nothing else. Supabase's error words never reach the page (a wrong password is 400 or
401, any other failure 502). The service-role key is never read here.

Counted by caller address (`caller_address`, #583), `MOST` calls in any `WINDOW_S` seconds, in
this process (one worker, `test_deploy_config.py`): Supabase sees only this service's address, so
a flood must be stopped here, before it uses up Supabase's own per-address sign-in limit for
every manager. At most `CONCURRENT` calls wait on Supabase at once (each holds a pool thread).
"""

import json
import logging
import math
import os
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from typing import Any

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field

from tamal_contracts.common import ErrorCode

from .v1.caller_address import caller_address
from .v1.errors import ApiError, unavailable
from .v1.pos_strangers import address_key

log = logging.getLogger(__name__)

URL_VAR = "TAMAL_SUPABASE_URL"
KEY_VAR = "TAMAL_SUPABASE_ANON_KEY"
MOST = 10
WINDOW_S = 60
CONCURRENT = 8
TIMEOUT = 10
KEPT_ADDRESSES = 10_000

router = APIRouter()
_lock = threading.Lock()
_seen: dict[str, deque[float]] = {}
_waiting = threading.BoundedSemaphore(CONCURRENT)


class SignIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=256)


def reset() -> None:
    """Forgets every count (tests)."""
    with _lock:
        _seen.clear()


def _open(request: urllib.request.Request, timeout: float) -> Any:
    # shortcut: urllib (httpx2 is a dev-only dependency of apps/api), no retries: a failed
    # sign-in is tried again by the manager.
    return urllib.request.urlopen(request, timeout=timeout)


def _count(address: str) -> int | None:
    """Counts one call; returns the seconds to wait when the address is over the limit."""
    now = time.monotonic()
    with _lock:
        times = _seen.setdefault(address_key(address), deque())
        while times and now - times[0] >= WINDOW_S:
            times.popleft()
        if len(times) >= MOST:
            return max(1, math.ceil(WINDOW_S - (now - times[0])))
        times.append(now)
        if len(_seen) > KEPT_ADDRESSES:  # drop the addresses whose window is over
            for key in [k for k, t in _seen.items() if not t or now - t[-1] >= WINDOW_S]:
                del _seen[key]
        return None


def _bad_gateway() -> ApiError:
    return ApiError(
        502,
        ErrorCode.unavailable,
        "The sign-in service did not answer as expected.",
        "No pudimos iniciar sesión ahora. Intenta de nuevo en un momento.",
    )


@router.post("/auth/v1/token", include_in_schema=False)
def sign_in(request: Request, body: SignIn) -> dict[str, Any]:
    if dict(request.query_params) != {"grant_type": "password"}:
        raise ApiError(
            400,
            ErrorCode.validation_error,
            "Only the password sign-in is available here.",
            "Revisa los datos e intenta de nuevo.",
        )
    base, key = os.environ.get(URL_VAR, "").rstrip("/"), os.environ.get(KEY_VAR, "")
    if not base.startswith(("http://", "https://")) or not key:
        log.error("auth_proxy: %s or %s is not set", URL_VAR, KEY_VAR)
        raise unavailable(30)
    wait = _count(caller_address(request))
    if wait is not None:
        raise ApiError(
            429,
            ErrorCode.rate_limited,
            f"Too many sign-in attempts from this network. Retry in {wait} seconds.",
            "Demasiados intentos desde esta red. Intenta de nuevo en un momento.",
            headers={"Retry-After": str(wait)},
        )
    upstream = urllib.request.Request(
        f"{base}/auth/v1/token?grant_type=password",
        data=json.dumps(body.model_dump()).encode(),
        headers={"apikey": key, "Content-Type": "application/json"},
        method="POST",
    )
    if not _waiting.acquire(blocking=False):
        raise unavailable(5)
    try:
        with _open(upstream, TIMEOUT) as response:
            session = json.load(response)
    except urllib.error.HTTPError as e:
        if e.code in (400, 401):
            raise ApiError(
                e.code,
                ErrorCode.validation_error if e.code == 400 else ErrorCode.unauthenticated,
                "Wrong email or password.",
                "Correo o contraseña incorrectos.",
            ) from None
        log.warning("auth_proxy: Supabase Auth answered %s", e.code)
        raise _bad_gateway() from None
    except (OSError, ValueError):  # no answer, a timeout, or an answer that is no JSON
        log.warning("auth_proxy: Supabase Auth did not answer")
        raise _bad_gateway() from None
    finally:
        _waiting.release()
    token, expires = session.get("access_token"), session.get("expires_in")
    if not isinstance(token, str) or isinstance(expires, bool) or not isinstance(expires, int):
        raise _bad_gateway()
    answer: dict[str, Any] = {"access_token": token, "expires_in": expires}
    if isinstance(session.get("refresh_token"), str):
        answer["refresh_token"] = session["refresh_token"]
    return answer
