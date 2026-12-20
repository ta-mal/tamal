"""TM-1116 against the local database: `POST /v1/files` and `GET /v1/files/{id}` with the bucket
as a dictionary (`MemoryStorage`; CI starts Supabase without Storage).

Two tenants of their own, each with an owner (a manager in the first), removed afterwards.
"""

import hashlib
import os
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from conformance_rig import Account
from fastapi import FastAPI
from fastapi.testclient import TestClient
from files_rig import MemoryStorage
from v1_rig import VERIFIER, token

from mermia_api import v1
from mermia_api.v1 import errors
from mermia_api.v1.files import LINK_SECONDS, MAX_BYTES, storage
from mermia_api.v1.session import token_verifier
from tamal_contracts.finance import StoredFile

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]
JPEG_HEAD = b"\xff\xd8\xff\xe0\x00\x10JFIF"
EXE = b"MZ\x90\x00\x03\x00\x00\x00" + b"\x00" * 1024


def photo(size: int, salt: int = 0) -> bytes:
    """A JPEG-looking body of `size` bytes; `salt` makes a different file of the same size."""
    return (JPEG_HEAD + salt.to_bytes(4, "big") + b"\xab" * size)[:size]


class Rig:
    def __init__(self, admin: Conn) -> None:
        self.admin = admin
        self.a, self.b = Account(admin), Account(admin)
        self.a.create()
        self.b.create()
        self.manager, self.manager_auth = uuid4(), uuid4()
        admin.execute(
            "insert into public.app_user (id, name, auth_user_id) values (%s, 'Gerente', %s)",
            (self.manager, self.manager_auth),
        )
        admin.execute(
            "insert into public.membership (tenant_id, user_id, role, location_ids, all_locations)"
            " values (%s, %s, 'manager', null, true)",  # all locations = no list (a check)
            (self.a.tenant, self.manager),
        )

    def cleanup(self) -> None:
        self.b.remove()
        self.a.remove()
        self.admin.execute("delete from public.app_user where id = %s", (self.manager,))

    def as_manager(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {token(self.manager_auth)}"}

    def rows(self, tenant: UUID) -> list[tuple[Any, ...]]:
        return self.admin.execute(
            "select id, sha256, purpose, mime, size, storage_path from public.raw_file"
            " where tenant_id = %s order by created_at",
            (tenant,),
        ).fetchall()


@pytest.fixture
def admin() -> Iterator[Conn]:
    url = os.environ.get("MERMIA_DB_URL")
    if not url:
        pytest.skip("MERMIA_DB_URL is not set")
    with psycopg.connect(url, autocommit=True) as c:
        yield c


@pytest.fixture
def rig(admin: Conn) -> Iterator[Rig]:
    made = Rig(admin)
    try:
        yield made
    finally:
        made.cleanup()


@pytest.fixture
def bucket() -> MemoryStorage:
    return MemoryStorage()


@pytest.fixture
def client(bucket: MemoryStorage) -> TestClient:
    app = FastAPI()
    errors.install(app)
    app.include_router(v1.router)
    app.dependency_overrides[token_verifier] = lambda: VERIFIER
    app.dependency_overrides[storage] = lambda: bucket
    return TestClient(app)


def up(
    client: TestClient,
    who: dict[str, str],
    data: bytes,
    purpose: str = "expense_receipt",
    name: str = "ticket.jpg",
    kind: str = "image/jpeg",
) -> Any:
    return client.post(
        "/v1/files", headers=who, files={"file": (name, data, kind)}, data={"purpose": purpose}
    )


def test_a_200_kb_photo_is_stored_with_its_hash(client: TestClient, rig: Rig, bucket: Any) -> None:
    data = photo(200 * 1024)
    r = up(client, rig.a.bearer, data)
    assert r.status_code == 201, r.text
    got = StoredFile.model_validate(r.json())
    assert got.sha256 == hashlib.sha256(data).hexdigest()
    assert (got.purpose.value, got.mime, got.size_bytes) == (
        "expense_receipt",
        "image/jpeg",
        200 * 1024,
    )
    assert got.url is None  # the link is asked for with GET
    path = f"{rig.a.tenant}/{got.sha256}"
    assert bucket.objects[path] == (data, "image/jpeg")  # private bucket, tenant folder, the hash
    assert [(r_[0], r_[5]) for r_ in rig.rows(rig.a.tenant)] == [(got.id, path)]


def test_the_same_file_again_is_the_same_file(client: TestClient, rig: Rig) -> None:
    data = photo(50_000)
    first = up(client, rig.a.bearer, data).json()
    again = up(client, rig.a.bearer, data, name="otro-nombre.jpg").json()
    assert again["id"] == first["id"] and again["created_at"] == first["created_at"]
    assert len(rig.rows(rig.a.tenant)) == 1
    assert up(client, rig.a.bearer, photo(50_000, salt=1)).json()["id"] != first["id"]


def test_the_same_bytes_in_another_tenant_are_that_tenants_own(
    client: TestClient, rig: Rig, bucket: Any
) -> None:
    data = photo(10_000)
    mine = up(client, rig.a.bearer, data).json()
    theirs = up(client, rig.b.bearer, data).json()
    assert mine["id"] != theirs["id"]
    assert f"{rig.a.tenant}/{mine['sha256']}" in bucket.objects
    assert f"{rig.b.tenant}/{theirs['sha256']}" in bucket.objects


def test_five_megabytes_and_a_byte_is_too_big(client: TestClient, rig: Rig, bucket: Any) -> None:
    r = up(client, rig.a.bearer, photo(MAX_BYTES + 1))
    assert r.status_code == 413, r.text[:200]
    assert r.json()["error"]["code"] == "payload_too_large"
    assert r.json()["error"]["message_es"]
    assert rig.rows(rig.a.tenant) == [] and bucket.objects == {}
    assert up(client, rig.a.bearer, photo(MAX_BYTES)).status_code == 201  # 5 MB exactly is fine


@pytest.mark.parametrize("data", [EXE, b"", b"<html></html>", b"GIF89a" + b"\x00" * 100])
def test_what_is_not_a_photo_is_refused_whatever_it_is_called(
    client: TestClient, rig: Rig, bucket: Any, data: bytes
) -> None:
    r = up(client, rig.a.bearer, data, name="ticket.jpg", kind="image/jpeg")  # it says it is a JPEG
    assert r.status_code == 415, r.text
    assert r.json()["error"]["code"] == "validation_error"  # the declared 415 shape (#1152)
    assert r.json()["error"]["message_es"]
    assert rig.rows(rig.a.tenant) == [] and bucket.objects == {}


def test_the_type_comes_from_the_bytes_not_the_header(client: TestClient, rig: Rig) -> None:
    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 100
    r = up(client, rig.a.bearer, png, name="x.jpg", kind="image/jpeg")
    assert r.status_code == 201 and r.json()["mime"] == "image/png"


def test_it_opens_with_a_link_that_lasts_ten_minutes(
    client: TestClient, rig: Rig, bucket: Any
) -> None:
    made = up(client, rig.a.bearer, photo(5000)).json()
    r = client.get(f"/v1/files/{made['id']}", headers=rig.a.bearer)
    assert r.status_code == 200, r.text
    got = StoredFile.model_validate(r.json())
    assert got.id == UUID(made["id"]) and got.sha256 == made["sha256"]
    assert got.url and got.url.startswith("https://storage.test/object/sign/raw-files/")
    assert (
        bucket.signed == [(f"{rig.a.tenant}/{made['sha256']}", LINK_SECONDS, None)]
        and LINK_SECONDS == 600
    )


def test_another_tenants_file_is_not_found(client: TestClient, rig: Rig, bucket: Any) -> None:
    made = up(client, rig.a.bearer, photo(5000)).json()
    r = client.get(f"/v1/files/{made['id']}", headers=rig.b.bearer)
    assert r.status_code == 404 and r.json()["error"]["code"] == "not_found"
    assert client.get(f"/v1/files/{uuid4()}", headers=rig.b.bearer).status_code == 404
    assert bucket.signed == []  # no link was made for it


def test_a_file_that_came_by_whatsapp_has_no_purpose_and_is_not_the_apis(
    client: TestClient, rig: Rig, admin: Conn
) -> None:
    row = admin.execute(
        "insert into public.raw_file (tenant_id, storage_path, sha256) values (%s, 'raw/x', %s)"
        " returning id",
        (rig.a.tenant, "c" * 64),
    ).fetchone()
    assert row is not None
    assert client.get(f"/v1/files/{row[0]}", headers=rig.a.bearer).status_code == 404


def test_without_finance_a_receipt_is_neither_stored_nor_opened(
    client: TestClient, rig: Rig, bucket: Any
) -> None:
    r = up(client, rig.as_manager(), photo(5000))
    assert r.status_code == 403 and r.json()["error"]["code"] == "forbidden"
    assert rig.rows(rig.a.tenant) == [] and bucket.objects == {}
    made = up(client, rig.a.bearer, photo(5000)).json()
    assert client.get(f"/v1/files/{made['id']}", headers=rig.as_manager()).status_code == 403


def test_it_needs_a_session_and_a_known_purpose(client: TestClient, rig: Rig) -> None:
    assert up(client, {}, photo(100)).status_code == 401
    assert client.get(f"/v1/files/{uuid4()}").status_code == 401
    assert up(client, rig.a.bearer, photo(100), purpose="selfie").status_code == 422
    assert (
        client.post(
            "/v1/files", headers=rig.a.bearer, data={"purpose": "expense_receipt"}
        ).status_code
        == 422
    )


def test_a_bucket_that_is_down_answers_503_and_stores_no_row(
    client: TestClient, rig: Rig, bucket: Any
) -> None:
    bucket.down = True
    r = up(client, rig.a.bearer, photo(5000))
    assert r.status_code == 503 and r.headers["Retry-After"]
    assert rig.rows(rig.a.tenant) == []


def test_an_expense_takes_its_own_tenants_receipt_and_no_one_elses(
    client: TestClient, rig: Rig, admin: Conn
) -> None:
    loc, cat = uuid4(), uuid4()
    admin.execute(
        "insert into public.location (id, tenant_id, name, timezone) values (%s, %s, 'Centro', %s)",
        (loc, rig.a.tenant, "America/Mexico_City"),
    )
    admin.execute(
        "insert into public.expense_category (id, tenant_id, name, kind)"
        " values (%s, %s, 'Otros', 'variable')",
        (cat, rig.a.tenant),
    )
    mine = up(client, rig.a.bearer, photo(5000)).json()
    theirs = up(client, rig.b.bearer, photo(5000, salt=9)).json()
    body = {
        "location_id": str(loc),
        "category_id": str(cat),
        "amount": 5000,
        "payment_method": "cash",
    }
    ok = client.post(
        "/v1/finance/expenses", headers=rig.a.bearer, json={**body, "receipt_file_id": mine["id"]}
    )
    assert ok.status_code == 201 and ok.json()["receipt_file_id"] == mine["id"], ok.text
    bad = client.post(
        "/v1/finance/expenses", headers=rig.a.bearer, json={**body, "receipt_file_id": theirs["id"]}
    )
    assert bad.status_code == 422, bad.text


PDF = b"%PDF-1.7\n" + b"x" * 500
CFDI = b'<?xml version="1.0"?><cfdi:Comprobante Version="4.0"/>'
SVG = b'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'


@pytest.mark.parametrize("data", [SVG, b"<html xmlns='http://www.w3.org/1999/xhtml'/>", CFDI])
def test_an_xml_is_never_a_receipt(client: TestClient, rig: Rig, bucket: Any, data: bytes) -> None:
    r = up(client, rig.a.bearer, data, name="ticket.xml", kind="application/xml")
    assert r.status_code == 415, r.text
    assert rig.rows(rig.a.tenant) == [] and bucket.objects == {}


def test_a_cfdi_is_kept_only_for_a_purchase_and_svg_never(client: TestClient, rig: Rig) -> None:
    ok = up(client, rig.a.bearer, CFDI, purpose="purchase_cfdi", name="f.xml", kind="text/xml")
    assert ok.status_code == 201 and ok.json()["mime"] == "application/xml", ok.text
    svg = up(client, rig.a.bearer, SVG, purpose="purchase_cfdi", name="f.xml", kind="text/xml")
    assert svg.status_code == 415
    photo = up(client, rig.a.bearer, photo_bytes(), purpose="purchase_cfdi")
    assert photo.status_code == 415  # a CFDI is an XML or a PDF, not a photo


def photo_bytes() -> bytes:
    return photo(5000)


def test_a_pdf_receipt_opens_as_a_download(client: TestClient, rig: Rig, bucket: Any) -> None:
    made = up(client, rig.a.bearer, PDF, name="t.pdf", kind="application/pdf").json()
    assert made["mime"] == "application/pdf"
    got = client.get(f"/v1/files/{made['id']}", headers=rig.a.bearer).json()
    assert got["url"].endswith(f"&download={made['sha256'][:12]}.pdf")
    # a photo is shown, not downloaded
    pic = up(client, rig.a.bearer, photo(5000)).json()
    client.get(f"/v1/files/{pic['id']}", headers=rig.a.bearer)
    assert bucket.signed[-1][2] is None


def test_the_same_bytes_for_another_purpose_are_a_409_without_the_id(
    client: TestClient, rig: Rig
) -> None:
    first = up(client, rig.a.bearer, photo(5000)).json()
    r = up(client, rig.a.bearer, photo(5000), purpose="waste_photo")
    assert r.status_code == 409 and r.json()["error"]["code"] == "conflict"
    assert first["id"] not in r.text
    assert [row[2] for row in rig.rows(rig.a.tenant)] == ["expense_receipt"]


def test_a_whatsapp_file_uploaded_again_takes_the_purpose_and_the_path(
    client: TestClient, rig: Rig, admin: Conn
) -> None:
    data = photo(5000)
    sha = hashlib.sha256(data).hexdigest()
    admin.execute(
        "insert into public.raw_file (tenant_id, storage_path, sha256) values (%s, 'raw/x', %s)",
        (rig.a.tenant, sha),
    )
    made = up(client, rig.a.bearer, data).json()
    (row,) = rig.rows(rig.a.tenant)
    assert row[0] == UUID(made["id"]) and row[2] == "expense_receipt"
    assert row[5] == f"{rig.a.tenant}/{sha}"
    assert (row[3], row[4]) == ("image/jpeg", len(data))  # the type and size of these bytes
