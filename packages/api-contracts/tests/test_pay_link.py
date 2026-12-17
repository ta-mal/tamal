"""TM-905, contract v0.55.0 (proposed): the one-time pay link of a check, printed as a QR on the
pre-check (contract section 9; decided by ERMO 2026-12-17)."""

import datetime as dt
import secrets
from typing import Any
from uuid import uuid4

import pytest
from pydantic import ValidationError

from tamal_contracts import API_VERSION
from tamal_contracts import qr_pay as q

NOW = dt.datetime(2026, 12, 17, 14, 0, tzinfo=dt.UTC)


def _link(**changes: Any) -> dict[str, Any]:
    token = secrets.token_urlsafe(16)
    base: dict[str, Any] = {
        "order_id": str(uuid4()),
        "check_id": str(uuid4()),
        "url": q.PAY_LINK_PAGE + token,
        "amount": 58000,
        "created_at": NOW.isoformat(),
        "expires_at": (NOW + q.PAY_LINK_TTL).isoformat(),
    }
    return {**base, **changes}


def test_the_version_names_the_pay_link() -> None:
    assert tuple(int(n) for n in API_VERSION.split(".")) >= (0, 55, 0)


def test_the_link_is_a_fragment_url_on_the_product_domain() -> None:
    link = q.CheckPayLink.model_validate(_link())
    assert link.url.startswith("https://tamal.app/p#")
    assert "?" not in link.url  # the token never sits in a query, which logs keep
    for bad in (
        "https://tamal.app/p",
        "https://evil.example/p#" + "A" * 22,
        "http://tamal.app/p#x",
    ):
        with pytest.raises(ValidationError):
            q.CheckPayLink.model_validate(_link(url=bad))


def test_a_link_expires_after_its_creation_and_is_for_money_due() -> None:
    with pytest.raises(ValidationError):
        q.CheckPayLink.model_validate(_link(expires_at=NOW.isoformat()))
    with pytest.raises(ValidationError):
        q.CheckPayLink.model_validate(_link(amount=0))


def test_the_token_is_the_same_shape_as_a_table_token() -> None:
    assert q.PAY_LINK_HEADER == "Tamal-Pay-Link"
    token = secrets.token_urlsafe(16)
    assert q.PayLinkToken is q.TableToken
    assert q.pay_link_token(q.PAY_LINK_PAGE + token) == token
    assert q.pay_link_token("https://tamal.app/m#" + token) is None


def test_the_link_names_no_amount_the_tablet_sends() -> None:
    # The tablet asks with no body at all: the amount is the server's, never the tablet's.
    assert not hasattr(q, "CheckPayLinkRequest")
    assert "amount" in q.CheckPayLink.model_fields
