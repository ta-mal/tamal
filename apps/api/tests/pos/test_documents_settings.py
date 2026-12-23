"""TM-161 round 2: a tenant whose POS settings were never saved still gets IVA 16 % and empty pick
lists (provisional, ERMO deciding), and the server says so in its log: by tenant id, with no name
and no secret (skeptic review, major "missing settings")."""

import logging
import secrets
from decimal import Decimal
from typing import Any
from uuid import uuid4

import pytest

from mermia_api.pos.documents import Reader
from mermia_api.server_secret import ServerSecrets
from mermia_fixtures import demo


class _Saved:
    """A stand-in connection whose tenant row holds `settings`."""

    def __init__(self, settings: dict[str, Any]) -> None:
        self.settings = settings

    def execute(self, *_: object) -> "_Saved":
        return self

    def fetchone(self) -> tuple[dict[str, Any]]:
        return (self.settings,)

    def fetchall(self) -> list[tuple[Any, ...]]:
        return []  # no card terminals (#1399)


def reader(settings: dict[str, Any]) -> Reader:
    secret = ServerSecrets({1: secrets.token_bytes(32)})
    return Reader(_Saved(settings), uuid4(), uuid4(), secrets.token_bytes(32), secret)  # type: ignore[arg-type]


@pytest.mark.parametrize("saved", [{}, {"default_tax_rate": "0.08"}], ids=["none", "partial"])
def test_unsaved_settings_fall_back_and_are_logged(
    caplog: pytest.LogCaptureFixture, saved: dict[str, Any]
) -> None:
    caplog.set_level(logging.WARNING, logger="mermia_api.pos.documents")
    r = reader(saved)
    settings = r.settings("0.1.0")
    assert settings.default_tax_rate == Decimal(saved.get("default_tax_rate", "0.16"))
    assert settings.void_reasons == [] and settings.discount_reasons == []
    [record] = caplog.records
    assert str(r.tenant_id) in record.getMessage()
    assert "secret" not in record.getMessage().lower()


def test_saved_settings_are_sent_as_saved_without_a_warning(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.WARNING, logger="mermia_api.pos.documents")
    saved = demo.SETTINGS.model_dump(mode="json", exclude={"version"})
    settings = reader(saved).settings("0.1.0")
    assert settings == demo.POS_SETTINGS.model_copy(update={"min_app_version": "0.1.0"})
    assert caplog.records == []
