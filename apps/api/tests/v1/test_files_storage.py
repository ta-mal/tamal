"""TM-1116 without a database: what the bytes are (`sniff`) and what the bucket is asked
(`SupabaseStorage`, against a local server that stands for Supabase Storage)."""

import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any, ClassVar

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from mermia_api.v1 import errors, files
from mermia_api.v1.files import (
    ALLOWED,
    BUCKET,
    ENVELOPE,
    LINK_SECONDS,
    MAX_BYTES,
    StorageError,
    SupabaseStorage,
    sniff,
)
from tamal_contracts.finance import FilePurpose

JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


@pytest.mark.parametrize(
    ("data", "mime"),
    [
        (JPEG, "image/jpeg"),
        (PNG, "image/png"),
        (b"RIFF\x24\x00\x00\x00WEBPVP8 ", "image/webp"),
        (b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00", "image/heic"),
        (b"\x00\x00\x00\x18ftypmif1\x00\x00\x00\x00", "image/heic"),
        (b"%PDF-1.7\n", "application/pdf"),
        (b'<?xml version="1.0" encoding="UTF-8"?><cfdi:Comprobante/>', "application/xml"),
        (b'\xef\xbb\xbf  <?xml version="1.0"?><cfdi:Comprobante/>', "application/xml"),
    ],
)
def test_the_bytes_say_what_a_file_is(data: bytes, mime: str) -> None:
    assert sniff(data) == mime


@pytest.mark.parametrize(
    "data",
    [
        b"MZ\x90\x00\x03\x00\x00\x00" + b"\x00" * 64,  # a Windows executable
        b"\x7fELF\x02\x01\x01" + b"\x00" * 64,  # a Linux one
        b"#!/bin/sh\nrm -rf /\n",
        b"<html><script>alert(1)</script></html>",
        b"GIF89a" + b"\x00" * 32,
        b'<?xml version="1.0"?><a/>',  # an XML that is not a CFDI
        b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00",  # a video
        b"RIFF\x24\x00\x00\x00WAVEfmt ",
        b"",
    ],
)
def test_anything_else_is_not_kept(data: bytes) -> None:
    assert sniff(data) is None


class _Fake(BaseHTTPRequestHandler):
    seen: ClassVar[list[dict[str, Any]]] = []
    status: ClassVar[int] = 200

    def do_POST(self) -> None:
        body = self.rfile.read(int(self.headers["Content-Length"]))
        self.seen.append({"path": self.path, "headers": dict(self.headers), "body": body})
        self.send_response(self.status)
        self.end_headers()
        if "/object/sign/" in self.path:
            link = self.path.removeprefix("/storage/v1") + "?token=abc"
            self.wfile.write(json.dumps({"signedURL": link}).encode())
        else:
            self.wfile.write(b'{"Key": "raw-files/x"}')

    def log_message(self, *_: Any) -> None:
        pass


@pytest.fixture
def storage_server(monkeypatch: pytest.MonkeyPatch) -> Iterator[type[_Fake]]:
    _Fake.seen, _Fake.status = [], 200
    server = HTTPServer(("127.0.0.1", 0), _Fake)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("TAMAL_SUPABASE_URL", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setenv("TAMAL_SUPABASE_SERVICE_ROLE_KEY", "service-key-for-the-test")
    try:
        yield _Fake
    finally:
        server.shutdown()


def test_put_sends_the_bytes_to_the_private_bucket_under_the_hash(
    storage_server: type[_Fake],
) -> None:
    SupabaseStorage().put("tenant/abc", JPEG, "image/jpeg")
    (call,) = storage_server.seen
    assert call["path"] == f"/storage/v1/object/{BUCKET}/tenant/abc"
    assert call["body"] == JPEG
    assert call["headers"]["Content-Type"] == "image/jpeg"
    assert call["headers"]["Authorization"] == "Bearer service-key-for-the-test"


def test_sign_asks_for_ten_minutes_and_returns_a_full_link(storage_server: type[_Fake]) -> None:
    url = SupabaseStorage().sign("tenant/abc", LINK_SECONDS)
    (call,) = storage_server.seen
    assert call["path"] == f"/storage/v1/object/sign/{BUCKET}/tenant/abc"
    assert json.loads(call["body"]) == {"expiresIn": 600}
    assert url.startswith("http://127.0.0.1:") and url.endswith("?token=abc")
    assert "/storage/v1/object/sign/raw-files/tenant/abc" in url


def test_a_refusing_bucket_is_a_storage_error(storage_server: type[_Fake]) -> None:
    storage_server.status = 500
    with pytest.raises(StorageError):
        SupabaseStorage().put("tenant/abc", JPEG, "image/jpeg")


def test_no_settings_is_a_storage_error(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("TAMAL_SUPABASE_URL", "MERMIA_SUPABASE_URL", "TAMAL_SUPABASE_SERVICE_ROLE_KEY"):
        monkeypatch.delenv(name, raising=False)
    with pytest.raises(StorageError):
        SupabaseStorage().sign("tenant/abc", 600)


CFDI = b'<?xml version="1.0" encoding="UTF-8"?>\n<cfdi:Comprobante Version="4.0" Total="10"/>'
SVG = b'<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'
XHTML = b'<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><script>1</script></html>'
XXE = b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><cfdi:Comprobante>&e;</cfdi:Comprobante>'


def test_only_a_cfdi_is_an_xml_we_keep() -> None:
    assert sniff(CFDI) == "application/xml"
    assert sniff(b"\xef\xbb\xbf" + CFDI) == "application/xml"
    stylesheet = b'<?xml version="1.0"?><?xml-stylesheet href="x.xsl"?><cfdi:Comprobante/>'
    other_pi = b'<?xml version="1.0"?><?php evil?><cfdi:Comprobante/>'
    for other in (
        stylesheet,
        other_pi,
        SVG,
        XHTML,
        XXE,
        b"<cfdi:Comprobanteevil/>",
        b"<a/>",
        b"<!DOCTYPE html><html/>",
    ):
        assert sniff(other) is None, other


def test_each_purpose_takes_only_its_own_types() -> None:
    assert "application/xml" not in ALLOWED[FilePurpose.expense_receipt]
    assert "application/xml" not in ALLOWED[FilePurpose.purchase_photo]
    assert "application/xml" not in ALLOWED[FilePurpose.waste_photo]
    assert ALLOWED[FilePurpose.purchase_cfdi] == {"application/xml", "application/pdf"}
    assert "application/pdf" in ALLOWED[FilePurpose.expense_receipt]
    assert "application/pdf" not in ALLOWED[FilePurpose.waste_photo]


def test_sign_with_download_asks_storage_for_an_attachment(storage_server: type[_Fake]) -> None:
    url = SupabaseStorage().sign("tenant/abc", LINK_SECONDS, "abc.pdf")
    assert url.endswith("?token=abc&download=abc.pdf")


@pytest.fixture
def capped() -> TestClient:
    app = FastAPI()
    errors.install(app)
    app.include_router(files.router, prefix="/v1")
    return TestClient(app)


def test_no_token_is_a_401_before_the_body_is_read(capped: TestClient) -> None:
    def never_read() -> Iterator[bytes]:
        yield b"x" * 1024
        raise AssertionError("the body was read for a stranger")

    r = capped.post(
        "/v1/files", content=never_read(), headers={"content-type": "multipart/form-data"}
    )
    assert r.status_code == 401 and r.json()["error"]["code"] == "unauthenticated"


def test_a_declared_length_over_the_cap_is_a_413_without_reading(capped: TestClient) -> None:
    big = MAX_BYTES + ENVELOPE + 1
    r = capped.post(
        "/v1/files",
        content=b"x" * big,
        headers={"authorization": "Bearer not-checked-yet", "content-type": "multipart/form-data"},
    )
    assert r.status_code == 413 and r.json()["error"]["code"] == "payload_too_large"


def test_a_chunked_body_is_counted_as_it_arrives(capped: TestClient) -> None:
    sent = 0

    def chunks() -> Iterator[bytes]:
        nonlocal sent
        for _ in range(100):  # 100 x 100 KB, with no Content-Length
            sent += 1
            yield b"x" * 100_000

    r = capped.post(
        "/v1/files",
        content=chunks(),
        headers={"authorization": "Bearer not-checked-yet", "content-type": "multipart/form-data"},
    )
    assert r.status_code == 413


@pytest.mark.parametrize(
    ("mime", "sent"),
    [
        ("application/pdf", "application/octet-stream"),
        ("application/xml", "application/octet-stream"),
        ("image/jpeg", "image/jpeg"),
        ("image/heic", "image/heic"),
    ],
)
def test_only_an_image_is_stored_with_its_own_type(
    storage_server: type[_Fake], mime: str, sent: str
) -> None:
    SupabaseStorage().put("tenant/abc", b"x", mime)
    assert storage_server.seen[0]["headers"]["Content-Type"] == sent
