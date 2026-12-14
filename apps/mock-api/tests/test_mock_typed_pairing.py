"""#319 (v0.44.0, proposed): a register with no camera pairs with a typed code the manager's
phone shows. Same rules as the QR token: 5 minutes, one device, the retry secret, and the
limit on unknown codes."""

from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import identity as i
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
LOC = str(demo.LOC)
SECRET = "r" * 42 + "w"


def _typed(name: str) -> i.PairingCode:
    made = client.post(
        "/v1/devices/pairing-codes",
        json={"location_id": LOC, "device_name": name, "way": "typed"},
    )
    assert made.status_code == 201, made.text
    return i.PairingCode.model_validate(made.json())


def _pair(code: str, device: UUID, secret: str = SECRET) -> Any:
    return client.post(
        "/v1/devices/pair",
        json={
            "code": code,
            "device_id": str(device),
            "platform": "windows",
            "app_version": "0.1.0",
            "retry_secret": secret,
        },
    )


def test_a_typed_code_has_no_qr_and_pairs_one_device_with_its_name() -> None:
    made = _typed("Caja sin camara")
    assert made.way is i.PairingWay.typed
    assert made.qr_text is None
    device = uuid4()
    looked = client.post("/v1/devices/pairing-codes/lookup", json={"code": made.code})
    assert looked.status_code == 200, looked.text
    paired = _pair(made.code, device)
    assert paired.status_code == 201, paired.text
    assert paired.json()["device"]["name"] == "Caja sin camara"
    assert _pair(made.code, device).json() == paired.json()  # a lost answer, same secret
    other = _pair(made.code, uuid4(), "s" * 42 + "w")
    assert other.status_code == 409
    assert other.json()["error"]["code"] == "pairing_code_used"


def test_a_new_typed_code_ends_the_one_before_and_two_codes_differ() -> None:
    first = _typed("Caja 319 b")
    second = _typed("Caja 319 b")
    assert first.code != second.code
    gone = _pair(first.code, uuid4())
    assert gone.status_code == 410
    assert _pair(second.code, uuid4()).status_code == 201


def test_a_wrong_typed_code_counts_towards_the_limit() -> None:
    # 5 unknown codes from one address, then 429 even for a right code
    limited = TestClient(app, client=("203.0.113.77", 5000))
    for n in range(5):
        wrong = limited.post("/v1/devices/pairing-codes/lookup", json={"code": f"AAAA-BBB{n + 2}"})
        assert wrong.status_code == 404, wrong.text
    made = _typed("Caja 319 c")
    blocked = limited.post("/v1/devices/pairing-codes/lookup", json={"code": made.code})
    assert blocked.status_code == 429
    assert "retry-after" in blocked.headers
