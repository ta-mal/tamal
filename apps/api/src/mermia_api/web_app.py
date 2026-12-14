"""TM-618: the API serves the tablet's built web app (`pnpm --filter @tamal/app build`, the static
`apps/app/dist`) on its own origin, so the app's `/v1` calls need no CORS, the caller-address rule
of #583 keeps seeing the tablet (no extra proxy hop), and a pairing QR never carries a server
address (contract 5.8).

- **The API keeps priority.** No route is added: the app answers only where the router found
  nothing (a `404`), for GET and HEAD, and never under the API's paths (`/v1`, `/health`). So the
  405s, the redirects to a trailing slash and the contract's error bodies stay as they were.
  `install` is called after the error handlers (`errors.install`) and wraps the one for `404`.
- **Fallback.** A path with no file extension answers `index.html` (the app's own routes). A path
  with an extension that is not in the build is `404`, never HTML: a stale hashed asset must fail
  loudly, not parse as a script.
- **Cache.** `/assets/*` (Vite names them by content hash) for a year; everything else, `index.html`
  included, `no-cache` (revalidate each time, so a deploy shows at the next open).
- **Nothing outside the build.** A path is resolved and must stay inside the build folder.
- **No build, nothing added.** A local API run or a test has no `dist`; the service then answers as
  before.
"""

import inspect
import os
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.responses import FileResponse, Response
from starlette.exceptions import HTTPException

DIST_ENV = "TAMAL_APP_DIR"
DEFAULT_DIST = Path(__file__).resolve().parents[4] / "apps" / "app" / "dist"
# Paths the API owns: a miss under them is a 404, not the app.
API_PREFIXES = ("v1", "auth/v1", "health")
LONG_CACHE = "public, max-age=31536000, immutable"
REVALIDATE = "no-cache"
SUPABASE_URL_ENV = "TAMAL_SUPABASE_URL"


def auth_origin() -> str | None:
    """The origin of the Supabase project the page signs managers in with (it calls Supabase Auth
    itself, with the project's public key; the API passes nothing through). None when unset or
    not an http(s) origin."""
    parts = urlsplit(os.environ.get(SUPABASE_URL_ENV, ""))
    if parts.scheme not in ("http", "https") or not parts.netloc:
        return None
    return f"{parts.scheme}://{parts.netloc}"


def security_headers() -> dict[str, str]:
    # The page loads only its own files and calls its own origin plus the sign-in's; the tablet's
    # camera reads the pairing QR. Fonts and small images may be inlined by the build (data:).
    connect = " ".join(["'self'", *filter(None, [auth_origin()])])
    return {
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": (
            # 'wasm-unsafe-eval': the tablet's local database is SQLite compiled to WebAssembly
            # (TM-142). It allows compiling WebAssembly only, never eval() of JavaScript.
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; "
            "style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; "
            f"worker-src 'self' blob:; connect-src {connect}; object-src 'none'; "
            "base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
        ),
        "Permissions-Policy": "camera=(self), microphone=(), geolocation=()",
    }


def dist_dir() -> Path:
    return Path(os.environ.get(DIST_ENV) or DEFAULT_DIST)


def _is_api_path(path: str) -> bool:
    return any(path == p or path.startswith(p + "/") for p in API_PREFIXES)


def install(app: FastAPI, dist: Path | None = None) -> bool:
    """Adds the app's routes if the build exists; returns whether it did."""
    root = (dist or dist_dir()).resolve()
    index = (root / "index.html").resolve()
    if not (index.is_relative_to(root) and index.is_file()):  # a link out of the build: no app
        return False

    headers_of_the_page = security_headers()  # the host's env is fixed while the service runs

    def send(file: Path) -> FileResponse:
        long = file.parent.name == "assets" and file.parent.parent == root
        headers = {**headers_of_the_page, "Cache-Control": LONG_CACHE if long else REVALIDATE}
        # Named here, not left to the host's MIME table: a browser streams-compiles only this.
        wasm = "application/wasm" if file.suffix == ".wasm" else None
        return FileResponse(file, headers=headers, media_type=wasm)

    def page_for(path: str) -> FileResponse | None:
        """The file for `path`, `index.html` for an app route, None for what is no page."""
        if path:
            try:
                candidate = (root / path).resolve()
                found = candidate.is_relative_to(root) and candidate.is_file()
            except (ValueError, OSError):  # a NUL byte or a name too long: no such file
                return None
            if found:
                return send(candidate)
            if "." in path.rsplit("/", 1)[-1]:
                return None
        return send(index)

    previous = app.exception_handlers.get(HTTPException, http_exception_handler)

    async def serve_the_app_on_a_miss(request: Request, exc: Exception) -> Response:
        # Only a `404` that no route answered, for GET and HEAD, outside the API's paths: every
        # other answer (405, the redirect to a trailing slash, the contract's error body) is the
        # router's own, as before.
        if (
            isinstance(exc, HTTPException)
            and exc.status_code == 404
            and "endpoint" not in request.scope  # no route answered: it is not a route's own 404
            and request.method in ("GET", "HEAD")
            and not _is_api_path(request.scope["path"].lstrip("/"))
            and (page := page_for(request.scope["path"].lstrip("/"))) is not None
        ):
            return page
        answer = previous(request, exc)
        return await answer if inspect.isawaitable(answer) else answer

    app.add_exception_handler(HTTPException, serve_the_app_on_a_miss)
    return True
