"""#319 (v0.44.0, proposed): a typed pairing code for a register with no camera, against the
database. It is stored only as a hash, never in the audit row or the log; it pairs one device,
once, in 5 minutes; a wrong one counts towards the same limit as a wrong token (five, then
429 even for a right code); a new one ends the one before it."""

import logging
from collections.abc import Iterator
from uuid import uuid4

import pytest
from pairing_rig import CENTRO, OWNER, RETRY_SECRET, Pairing, pairing, sha256
from route_rig import SECRETS

from mermia_api.v1.devices import _lazy_pos_secrets
from tamal_contracts.identity import PairingCode, PairingWay, PairResponse

pytestmark = pytest.mark.db


@pytest.fixture
def qr(db_url: str) -> Iterator[Pairing]:
    with pairing(db_url) as rig:
        yield rig


def typed(qr: Pairing, name: str = "Caja sin camara") -> PairingCode:
    answer = qr.api.post(
        "/v1/devices/pairing-codes",
        json={"location_id": str(CENTRO), "device_name": name, "way": "typed"},
        headers=qr.bearer(OWNER),
    )
    assert answer.status_code == 201, answer.text
    made = PairingCode.model_validate(answer.json())
    qr.made(made.code)
    return made


def test_a_typed_code_is_stored_only_as_a_hash_and_never_audited(qr: Pairing) -> None:
    made = typed(qr)
    assert made.way is PairingWay.typed and made.qr_text is None
    # a keyed hash, not the plain SHA-256 of 40 bits that one GPU reverses within the 5 minutes
    keyed = SECRETS.typed_code_hash(made.code)
    assert keyed != sha256(made.code)
    assert (
        qr.one(
            "select expires_at - created_at from public.device_pairing_code where code_hash = %s",
            (keyed,),
        ).total_seconds()
        == 300
    )
    assert (
        qr.one(
            "select count(*) from public.device_pairing_code where code_hash = %s",
            (sha256(made.code),),
        )
        == 0
    )
    assert qr.one("select count(*) from public.device_pairing_code where code_hash = %s",
                  (made.code,)) == 0  # fmt: skip
    audit = qr.one(
        """select after::text from public.audit_log where action = 'device.pairing_code_created'
           and actor_user_id = %s order by ts desc limit 1""",
        (OWNER,),
    )
    assert (
        audit is not None
        and made.code not in audit
        and SECRETS.typed_code_hash(made.code) not in audit
    )


def test_a_register_pairs_with_the_typed_code_once(
    qr: Pairing, caplog: pytest.LogCaptureFixture
) -> None:
    made = typed(qr)
    looked = qr.look(made.code)
    assert looked.status_code == 200, looked.text
    device = uuid4()
    with caplog.at_level(logging.DEBUG):
        paired = qr.pair(made.code, device)
    assert paired.status_code == 201, paired.text
    assert PairResponse.model_validate(paired.json()).device.name == "Caja sin camara"
    assert made.code not in caplog.text
    again = qr.pair(made.code, device)  # a lost answer, same retry secret
    assert again.status_code == 201, again.text
    other = qr.pair(made.code, uuid4(), retry_secret="s" * 42 + "w")
    assert other.status_code == 409 and other.json()["error"]["code"] == "pairing_code_used"
    stranger = qr.pair(made.code, device, retry_secret="t" * 42 + "w")
    assert stranger.status_code == 409
    assert RETRY_SECRET != "t" * 42 + "w"


def test_only_a_typed_code_needs_the_server_secret(qr: Pairing) -> None:
    """Skeptic round 2: a QR is a plain hash, and a caller who may not make codes gets 403,
    both with no secret in the environment (as CI's database job has none)."""

    def missing() -> object:
        raise RuntimeError("no server secret")

    qr.api.app.dependency_overrides[_lazy_pos_secrets] = lambda: missing  # type: ignore[attr-defined]
    try:
        made = qr.api.post(
            "/v1/devices/pairing-codes",
            json={"location_id": str(CENTRO), "device_name": "Caja sin secreto"},
            headers=qr.bearer(OWNER),
        )
        assert made.status_code == 201, made.text
        qr.made(made.json()["code"])
        waiter = qr.api.post(
            "/v1/devices/pairing-codes",
            json={"location_id": str(CENTRO), "device_name": "Caja", "way": "typed"},
            headers=qr.bearer(qr.cashier("waiter")),
        )
        assert waiter.status_code == 403, waiter.text
    finally:
        qr.api.app.dependency_overrides[_lazy_pos_secrets] = lambda: lambda: SECRETS  # type: ignore[attr-defined]


def test_a_new_typed_code_ends_the_one_before(qr: Pairing) -> None:
    first = typed(qr, "Caja 319 b")
    second = typed(qr, "Caja 319 b")
    assert first.code != second.code
    assert qr.pair(first.code).status_code == 410
    assert qr.pair(second.code).status_code == 201


def test_wrong_typed_codes_are_limited_like_wrong_tokens(qr: Pairing) -> None:
    made = typed(qr)
    for n in range(5):
        wrong = qr.look(f"AAAA-BBB{n + 2}")
        assert wrong.status_code == 404, wrong.text
    blocked = qr.look(made.code)
    assert blocked.status_code == 429
    assert int(blocked.headers["retry-after"]) > 0
