"""TM-1116: `POST /v1/files` and `GET /v1/files/{id}`, a photo or a document the app uploads (a
receipt on an expense now; a purchase photo, a CFDI or a waste photo later).

- The bytes live in the private Storage bucket `raw-files` as `<tenant_id>/<sha256>`; the row that
  says whose they are is `public.raw_file` (`migrations/20261219160000_raw_file_purpose.sql`,
  written and read through `app.store_file` and `app.read_file`). The same bytes twice in a tenant
  are one row: the second upload answers the first one's id.
- What it is comes from the BYTES (`sniff`), never from the client's header or file name, and each
  purpose takes only some types (`ALLOWED`): a receipt is an image or a PDF, a purchase's CFDI an
  XML (only one whose root is `cfdi:Comprobante`, never an SVG or an XHTML) or a PDF; anything
  else is `415`. Over 5 MiB is `413`, said before the body is read when the header says so
  (`Capped`).
- The same bytes for ANOTHER purpose are `409`: the answer never carries the other file's id.
- The permission depends on the purpose (`ACCESS`, the only place that says so): the receipt of an
  expense is `finance.write` to upload and `finance.read` to open. A file of another tenant is
  `404`, as one that does not exist.
- `GET` answers the file with `url`, a link to the bucket that stops working after 10 minutes. The
  bucket is never public: the API signs with the service key, which only this module holds. Only
  an image is shown by the browser; a PDF or an XML is signed with `download`, so Storage sends
  it as an attachment.
"""

import hashlib
import json
import logging
import re
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Coroutine
from dataclasses import dataclass
from typing import Annotated, Any, Protocol
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, File, Form, Request, Response, UploadFile
from fastapi.routing import APIRoute
from fastapi.security.utils import get_authorization_scheme_param
from starlette.types import Message

from mermia_contracts import envvars
from tamal_contracts import finance as f
from tamal_contracts.common import ErrorCode, ErrorResponse
from tamal_contracts.permissions import Permission as P

from .errors import ApiError, forbidden, not_found, unauthenticated, unavailable
from .session import UserSession

log = logging.getLogger(__name__)
TAG = "Files"
BUCKET = "raw-files"
MAX_BYTES = 5 * 1024 * 1024
ENVELOPE = 64 * 1024
"""What a multipart body adds to the file: its boundaries and the `purpose` field."""
LINK_SECONDS = 600
RETRY_AFTER = 5
TIMEOUT = 15
_COLUMNS = "id, purpose, mime, size, sha256, created_at, storage_path"


@dataclass(frozen=True, slots=True)
class Access:
    read: P
    write: P


ACCESS: dict[f.FilePurpose, Access] = {
    f.FilePurpose.expense_receipt: Access(P.finance_read, P.finance_write),
    f.FilePurpose.purchase_photo: Access(P.purchasing_read, P.purchasing_write),
    f.FilePurpose.purchase_cfdi: Access(P.purchasing_read, P.purchasing_write),
    f.FilePurpose.waste_photo: Access(P.inventory_read, P.inventory_waste),
}
"""What a caller needs for a file by what it is for. One line to add when a screen gets its own."""

IMAGES = frozenset({"image/jpeg", "image/png", "image/webp", "image/heic"})
ALLOWED: dict[f.FilePurpose, frozenset[str]] = {
    f.FilePurpose.expense_receipt: IMAGES | {"application/pdf"},
    f.FilePurpose.purchase_photo: IMAGES,
    f.FilePurpose.waste_photo: IMAGES,
    f.FilePurpose.purchase_cfdi: frozenset({"application/xml", "application/pdf"}),
}
EXTENSION = {"application/pdf": "pdf", "application/xml": "xml"}

_HEIC_BRANDS = (b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"mif1", b"msf1")


def sniff(data: bytes) -> str | None:
    """The type of a file from its first bytes (magic numbers); None when it is not one we keep."""
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[4:8] == b"ftyp" and data[8:12] in _HEIC_BRANDS:
        return "image/heic"
    if data.startswith(b"%PDF-"):
        return "application/pdf"
    if _is_cfdi(data):
        return "application/xml"
    return None


_CFDI_ROOT = re.compile(
    rb"\A(?:\xef\xbb\xbf)?\s*(?:<\?xml\s[^>]*\?>\s*)?(?:<!--.*?-->\s*)*<cfdi:Comprobante[\s>/]",
    re.S,
)


def _is_cfdi(data: bytes) -> bool:
    """An XML whose root is `cfdi:Comprobante`: the only XML kept. A look at the first bytes, with
    no parser, so nothing is resolved or fetched; a DOCTYPE or an entity anywhere refuses it, and
    an SVG or an XHTML is not this root."""
    lowered = data.lower()
    if b"<!doctype" in lowered or b"<!entity" in lowered:
        return False
    return _CFDI_ROOT.match(data) is not None


class StorageError(Exception):
    """The bucket could not take or sign the file."""


class FileStorage(Protocol):
    def put(self, path: str, data: bytes, mime: str) -> None: ...

    def sign(self, path: str, seconds: int, download: str | None = None) -> str:
        """A link that stops working after `seconds`. With `download` (a file name) Storage sends
        the object as an attachment, so the browser saves it instead of showing it."""
        ...


class SupabaseStorage:
    """The private bucket through Supabase Storage's REST API, with the service key.

    shortcut: urllib as `admin/invite.py` (httpx2 is a dev-only dependency of apps/api), one try
    and no retry; a failure is a `503` and the app sends again. Upgrade with a pool (TM-151).
    """

    def _call(self, method: str, path: str, body: bytes, content_type: str) -> bytes:
        base, key = envvars.read("SUPABASE_URL"), envvars.read("SUPABASE_SERVICE_ROLE_KEY")
        if not base or not key or not base.startswith(("http://", "https://")):
            log.error("files: set TAMAL_SUPABASE_URL and TAMAL_SUPABASE_SERVICE_ROLE_KEY")
            raise StorageError("storage is not configured")
        request = urllib.request.Request(
            f"{base.rstrip('/')}/storage/v1{path}",
            data=body,
            method=method,
            headers={
                "apikey": key,
                "Authorization": f"Bearer {key}",
                "Content-Type": content_type,
                "x-upsert": "true",  # the path is the hash: the same name is the same bytes
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
                answer: bytes = response.read()
                return answer
        except urllib.error.HTTPError as e:
            log.warning("files: storage answered %s to %s", e.code, method)
            raise StorageError(f"storage answered {e.code}") from None
        except OSError:
            log.warning("files: storage did not answer a %s", method)
            raise StorageError("storage did not answer") from None

    def put(self, path: str, data: bytes, mime: str) -> None:
        # Only an image is stored as what it is: Storage serves an object with the type it was
        # sent with, so a PDF or an XML sent as such could show inline. The real type is in the DB.
        kept = mime if mime.startswith("image/") else "application/octet-stream"
        self._call("POST", f"/object/{BUCKET}/{urllib.parse.quote(path)}", data, kept)

    def sign(self, path: str, seconds: int, download: str | None = None) -> str:
        answer = self._call(
            "POST",
            f"/object/sign/{BUCKET}/{urllib.parse.quote(path)}",
            json.dumps({"expiresIn": seconds}).encode(),
            "application/json",
        )
        try:
            signed = json.loads(answer)["signedURL"]
        except (ValueError, KeyError, TypeError):
            raise StorageError("storage sent no link") from None
        base = (envvars.read("SUPABASE_URL") or "").rstrip("/")
        link = f"{base}/storage/v1{signed}"
        # the token does not cover this parameter: Storage reads it when the link is opened
        return link if download is None else f"{link}&download={urllib.parse.quote(download)}"


def _too_large() -> ApiError:
    return ApiError(
        413,
        ErrorCode.payload_too_large,
        "The file is over 5 MB.",
        "La foto pesa más de 5 MB. Elige otra o toma una más chica.",
    )


class Capped(APIRoute):
    """As `pos_push._ByteCountedRoute`: a request with no bearer token buffers nothing, the
    declared length is checked before a byte is read, and the bytes are counted as they arrive
    (a chunked body has no length, and a header can say less than what follows)."""

    refusal = staticmethod(_too_large)

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def capped(request: Request) -> Response:
            # shortcut: no stranger-token refusal or rate limit before the body is read (pos_push
            # has them for device tokens; an account JWT is checked later, by the dependency).
            # Upgrade with a per-address limit when the API faces the open internet at scale.
            scheme, token = get_authorization_scheme_param(request.headers.get("authorization"))
            if scheme.lower() != "bearer" or not token:
                raise unauthenticated()  # before a byte is read: strangers buffer nothing
            declared = request.headers.get("content-length", "")
            if declared.isdigit() and int(declared) > MAX_BYTES + ENVELOPE:
                raise self.refusal()
            body = bytearray()
            async for chunk in request.stream():
                body += chunk
                if len(body) > MAX_BYTES + ENVELOPE:
                    raise self.refusal()
            whole = bytes(body)

            async def replay() -> Message:
                return {"type": "http.request", "body": whole, "more_body": False}

            return await handler(Request(request.scope, replay))

        return capped


router = APIRouter(route_class=Capped)


def storage() -> FileStorage:
    """The bucket behind the routes (a test puts a fake here with `dependency_overrides`)."""
    return SupabaseStorage()


Bucket = Annotated[FileStorage, Depends(storage)]


def _stored(row: tuple[object, ...], url: str | None = None) -> f.StoredFile:
    return f.StoredFile.model_validate(
        {
            "id": row[0], "purpose": row[1], "mime": row[2], "size_bytes": row[3],
            "sha256": row[4], "created_at": row[5], "url": url,
        }
    )  # fmt: skip


@router.post(
    "/files",
    tags=[TAG],
    status_code=201,
    summary="Upload a photo or a document",
    description=(
        "Returns an id to attach to an expense or a waste entry. A JPEG, PNG, WebP, HEIC, PDF or"
        " XML of up to 5 MiB, told by its bytes (`415` otherwise, `413` when it is bigger). The"
        " same file twice gives the same id."
    ),
    response_model=f.StoredFile,
    responses={
        413: {
            "model": ErrorResponse,
            "description": "`payload_too_large`: the file is over 5 MiB.",
        },
        415: {
            "model": ErrorResponse,
            "description": "`validation_error`: the bytes are not a kind kept for this purpose.",
        },
    },
)
def upload_file(
    s: UserSession,
    bucket: Bucket,
    file: Annotated[UploadFile, File(description="The bytes.")],
    purpose: Annotated[f.FilePurpose, Form(description="What it is for.")],
) -> f.StoredFile:
    s.require(ACCESS[purpose].write)
    data = file.file.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise _too_large()
    mime = sniff(data)
    if mime is None or mime not in ALLOWED[purpose]:
        raise ApiError(
            415,
            ErrorCode.validation_error,
            "This kind of file is not kept for this use.",
            "Este tipo de archivo no se guarda aquí. Usa una foto (JPG, PNG, WebP, HEIC) o un PDF.",
        )
    sha = hashlib.sha256(data).hexdigest()
    path = f"{s.caller.tenant_id}/{sha}"
    try:
        bucket.put(path, data, mime)
        row = s.conn.execute(
            f"select {_COLUMNS} from app.store_file(%s, %s, %s, %s)",
            (sha, mime, len(data), purpose.value),
        ).fetchone()
    except StorageError:
        raise unavailable(RETRY_AFTER) from None
    except psycopg.errors.InsufficientPrivilege:
        log.warning("files.refused request=%s", s.request_id)
        raise forbidden() from None
    except psycopg.errors.UniqueViolation:  # the same bytes are kept for another purpose
        raise ApiError(
            409,
            ErrorCode.conflict,
            "These bytes are already stored for another purpose.",
            "Este archivo ya se guardó para otro uso. Toma o elige otra foto.",
        ) from None
    assert row is not None
    log.info("files.stored request=%s file=%s purpose=%s", s.request_id, row[0], purpose.value)
    return _stored(row)


@router.get(
    "/files/{id}",
    tags=[TAG],
    summary="Get a short-lived link to a file",
    description="`url` stops working after 10 minutes: ask again for a new one.",
    response_model=f.StoredFile,
)
def get_file(id: UUID, s: UserSession, bucket: Bucket) -> f.StoredFile:
    try:
        row = s.conn.execute(f"select {_COLUMNS} from app.read_file(%s)", (id,)).fetchone()
    except psycopg.errors.InsufficientPrivilege:  # a PIN session has no account to read as
        raise forbidden() from None
    if row is None:
        raise not_found("file")
    s.require(ACCESS[f.FilePurpose(row[1])].read)
    try:
        mime: str = row[2]
        name = None if mime.startswith("image/") else f"{row[4][:12]}.{EXTENSION.get(mime, 'bin')}"
        url = bucket.sign(row[6], LINK_SECONDS, name)
    except StorageError:
        raise unavailable(RETRY_AFTER) from None
    return _stored(row, url)
