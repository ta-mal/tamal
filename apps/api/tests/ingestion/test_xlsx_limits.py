"""An uploaded workbook is untrusted: its unzipped size, its declared width and its text are
bounded before any parser sees them."""

import io
import zipfile

import pytest
from openpyxl import Workbook

from mermia_api.ingestion import xlsx
from mermia_api.ingestion.errors import MalformedReport, UnreadableFile
from mermia_api.ingestion.safe_text import MAX_TEXT


def _book(*rows: list[object]) -> bytes:
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Hoja"
    for row in rows:
        ws.append(row)
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def _with_dimension(data: bytes, ref: str) -> bytes:
    """The same workbook, its sheet claiming another size in <dimension>."""
    src = zipfile.ZipFile(io.BytesIO(data))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as dst:
        for info in src.infolist():
            body = src.read(info)
            if info.filename == "xl/worksheets/sheet1.xml":
                text = body.decode()
                start = text.index("<dimension ")
                end = text.index("/>", start) + 2
                body = (text[:start] + f'<dimension ref="{ref}"/>' + text[end:]).encode()
            dst.writestr(info.filename, body)
    return out.getvalue()


def test_a_workbook_too_big_once_unzipped_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    data = _book(["Clave", "Descripción"], ["P1", "Taco"])
    monkeypatch.setattr(xlsx, "MAX_UNZIPPED_BYTES", 1000)
    with pytest.raises(UnreadableFile) as e:
        xlsx.open_workbook(data)
    assert "demasiado grande" in e.value.message_es


def test_a_file_that_is_not_a_zip_is_unreadable() -> None:
    with pytest.raises(UnreadableFile):
        xlsx.open_workbook(b"not a workbook at all")


def test_a_false_dimension_does_not_widen_the_rows() -> None:
    data = _with_dimension(_book(["P1", "Taco", 3]), "A1:XFD1048576")
    rows = xlsx.rows(xlsx.open_workbook(data), "Hoja")
    assert rows[0][:3] == ("P1", "Taco", 3)
    assert all(len(r) <= xlsx.MAX_COLS for r in rows)


def test_text_drops_bidi_overrides_and_is_capped() -> None:
    assert xlsx.text("Taco ‮pastor‬") == "Taco pastor"
    long = xlsx.text("x" * 5000)
    assert long is not None and len(long) == MAX_TEXT


def test_a_bad_number_is_echoed_short() -> None:
    with pytest.raises(MalformedReport) as e:
        xlsx.number("9" * 100_000 + "abc", "la fila 3")
    assert len(e.value.message_es) < 200
    assert len(e.value.detail) < 200
