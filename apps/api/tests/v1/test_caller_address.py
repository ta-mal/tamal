"""#583: the address the limits count a caller under is one it cannot choose, a caller that sends
from Cloudflare's own ranges (a Cloudflare Worker) included.

Staging's path (#508): client → Cloudflare → Render's load balancer (10.x) → Render's proxy
(127.0.0.1) → uvicorn, each hop appending the address it saw to `X-Forwarded-For`. A Worker
calling from another Cloudflare account keeps the `X-Forwarded-For` it wrote, Cloudflare appends
the Worker's address (in Cloudflare's ranges) and sets `CF-Connecting-IP` to it. The requests
here go through uvicorn's own `ProxyHeadersMiddleware` with `render.yaml`'s trusted list.
"""

import logging
import re
import secrets
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
import yaml
from fastapi.testclient import TestClient
from starlette.requests import Request
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from mermia_api.main import app
from mermia_api.server_secret import ServerSecrets
from mermia_api.v1 import caller_address, devices, pos_device, pos_strangers
from mermia_api.v1.errors import unauthenticated
from mermia_api.v1.pos_device import TOKEN_PREFIX

ROOT = Path(__file__).resolve().parents[4]
SNAPSHOT = f"/v1/pos/snapshot?location_id={uuid4()}"
WORKER = "2a06:98c0:3600::103"  # Cloudflare's one address for Workers calling another account
EDGE = "172.71.191.6"  # a Cloudflare edge, as staging logged it before #508
BALANCER = "10.1.2.3"  # Render's load balancer
CLIENT = "203.0.113.7"


def _trusted() -> str:
    blueprint = yaml.safe_load((ROOT / "render.yaml").read_text())
    (service,) = blueprint["services"]
    allowed = re.search(r"--forwarded-allow-ips\s+(\S+)", service["startCommand"])
    assert allowed is not None
    return allowed.group(1)


def _forwarded(*entries: str) -> list[str]:
    return [", ".join(entries)]


def test_a_worker_is_counted_under_cloudflares_workers_address_whatever_it_forges() -> None:
    for forged in ("6.6.6.6", "198.51.100.9", "2001:db8::1"):
        forwarded = _forwarded(forged, WORKER, EDGE, BALANCER)
        assert caller_address.resolve(forged, forwarded, [WORKER]) == WORKER


def test_a_client_through_cloudflare_is_counted_under_its_own_address() -> None:
    forwarded = _forwarded("6.6.6.6", CLIENT, EDGE, BALANCER)
    assert caller_address.resolve(CLIENT, forwarded, [CLIENT]) == CLIENT


@pytest.mark.parametrize(
    ("forwarded", "cf"),
    [
        ([], []),  # no proxy: a local run, a test
        (_forwarded(CLIENT), []),  # a caller that reached Render without Cloudflare
        (_forwarded("6.6.6.6", CLIENT, BALANCER), ["6.6.6.6"]),  # its CF header is not Cloudflare's
        (_forwarded(CLIENT, "not-an-address", BALANCER), [CLIENT]),
        ([f"{CLIENT}, {EDGE}", BALANCER], ["6.6.6.6", CLIENT]),  # two CF-Connecting-IP lines
        (_forwarded(CLIENT, EDGE, BALANCER), ["nonsense"]),
    ],
)
def test_otherwise_it_is_uvicorns_address(forwarded: list[str], cf: list[str]) -> None:
    assert caller_address.resolve("192.0.2.1", forwarded, cf) == "192.0.2.1"


def test_each_line_of_forwarded_for_counts_as_the_hops_wrote_it() -> None:
    """A proxy may add its own `X-Forwarded-For` line instead of appending: read as one list."""
    forwarded = [f"6.6.6.6, {WORKER}", EDGE, BALANCER]
    assert caller_address.resolve("6.6.6.6", forwarded, [WORKER]) == WORKER


def test_a_fallback_behind_cloudflare_is_logged_once_per_reason(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caller_address._warned.clear()
    with caplog.at_level(logging.WARNING, logger=caller_address.__name__):
        for _ in range(3):
            caller_address.resolve(CLIENT, _forwarded(CLIENT, EDGE, BALANCER), [])
            caller_address.resolve(CLIENT, _forwarded(CLIENT, EDGE, BALANCER), [CLIENT, CLIENT])
            caller_address.resolve(CLIENT, _forwarded(CLIENT, "[2001:db8::1]:443", BALANCER), [])
    assert [r.message.split(":")[0] for r in caplog.records] == [
        "caller_address.no_cloudflare_header",
        "caller_address.unreadable_forwarded_for",
    ]
    assert CLIENT not in caplog.text, "never the address itself"


def test_the_cloudflare_ranges_are_render_yamls() -> None:
    """The ranges uvicorn trusts and the ones read here are the same list (no drift)."""
    trusted = {net for net in _trusted().split(",")}
    hops = {str(n) for n in caller_address.RENDER_HOPS} | {"127.0.0.1"}
    assert trusted - hops == {str(n) for n in caller_address.CLOUDFLARE}


def _request(forwarded: str, cf: str, client: str = "6.6.6.6") -> Request:
    scope: dict[str, Any] = {
        "type": "http",
        "client": (client, 0),  # what uvicorn set (by default the entry a Worker forged)
        "headers": [(b"x-forwarded-for", forwarded.encode()), (b"cf-connecting-ip", cf.encode())],
    }
    return Request(scope)


def test_pairing_counts_a_worker_under_cloudflares_workers_address() -> None:
    keys = ServerSecrets({1: secrets.token_bytes(32)})
    request = _request(f"6.6.6.6, {WORKER}, {EDGE}, {BALANCER}", WORKER)
    site, caller = devices._address(request, keys).split(":")
    assert site == keys.pairing_address("2a06:98c0:3600::/48")
    assert caller == keys.pairing_address("2a06:98c0:3600::/64")


def _pairing_key(host: str, keys: ServerSecrets) -> str:
    request = _request(f"{host}, {EDGE}, {BALANCER}", host, client=host)
    return devices._address(request, keys)


@pytest.mark.parametrize(
    ("one", "other"),
    [
        ("2001:db8:1:2::1", "2001:db8:1:2:ffff::9"),  # one /64
        ("2001:db8:1:2::1", "2001:db8:1:ffff::9"),  # #843: two /64s of one /48
        ("2001:db8:1:0::1", "2001:db8:1:fffe:1:2:3:4"),
        ("::ffff:203.0.113.7", "203.0.113.7"),
    ],
)
def test_pairing_counts_an_ipv6_caller_per_48(one: str, other: str) -> None:
    """One site's /48 is one ceiling of wrong codes (#843, #949: its /64s each have a budget under
    it); an IPv4-mapped address is its IPv4 one."""
    keys = ServerSecrets({1: secrets.token_bytes(32)})
    assert _pairing_key(one, keys).split(":")[0] == _pairing_key(other, keys).split(":")[0]


def test_two_64s_of_one_48_have_their_own_budgets_and_an_ipv4_caller_has_one_key() -> None:
    keys = ServerSecrets({1: secrets.token_bytes(32)})
    same = _pairing_key("2001:db8:1:2::1", keys), _pairing_key("2001:db8:1:2:ffff::9", keys)
    assert same[0] == same[1]
    a, b = _pairing_key("2001:db8:1:2::1", keys), _pairing_key("2001:db8:1:3::1", keys)
    assert a.split(":")[0] == b.split(":")[0]
    assert a.split(":")[1] != b.split(":")[1]
    assert ":" not in _pairing_key("203.0.113.7", keys)
    assert ":" not in _pairing_key("::ffff:203.0.113.7", keys)


@pytest.mark.parametrize(
    ("one", "other"),
    [
        ("2001:db8:1:2::1", "2001:db8:2:2::1"),  # two /48s
        ("203.0.113.7", "203.0.113.8"),  # IPv4 stays one address each
    ],
)
def test_pairing_does_not_share_a_budget_across_networks(one: str, other: str) -> None:
    keys = ServerSecrets({1: secrets.token_bytes(32)})
    assert _pairing_key(one, keys) != _pairing_key(other, keys)


def test_a_caller_cannot_move_its_pairing_budget_by_writing_forwarded_for() -> None:
    """Nothing it writes picks the /48 it is counted under (#583): the same hops, the same key."""
    keys = ServerSecrets({1: secrets.token_bytes(32)})
    real = "2001:db8:1:2::1"
    honest = _request(f"{real}, {EDGE}, {BALANCER}", real, client=real)
    forged = _request(f"2001:db8:9:9::1, {real}, {EDGE}, {BALANCER}", real, client=real)
    assert devices._address(honest, keys) == devices._address(forged, keys)


def _no_device(_conn: object, _token: str) -> Any:
    raise unauthenticated()


def _stand_in() -> Iterator[object]:
    yield object()


@pytest.fixture
def behind_render(monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    """The app as Render's proxy reaches it (uvicorn's middleware with the configured list); no
    database: every token is unknown."""
    pos_strangers.reset()
    monkeypatch.setattr(pos_device, "find_device", _no_device)
    monkeypatch.setattr(pos_device, "_all_token_hashes", list)
    app.dependency_overrides[pos_device.pos_connection] = _stand_in
    app.dependency_overrides[pos_device.pos_secrets] = lambda: ServerSecrets(
        {1: secrets.token_bytes(32)}
    )
    proxied = ProxyHeadersMiddleware(app, _trusted())  # type: ignore[arg-type]
    try:
        yield TestClient(proxied, client=("127.0.0.1", 50000))  # type: ignore[arg-type]
    finally:
        app.dependency_overrides.clear()
        pos_strangers.reset()


def test_a_worker_forging_a_new_address_each_time_is_still_held_back(
    behind_render: TestClient,
) -> None:
    """#335's limit on unknown tokens: the Worker's forged entries are all one caller."""
    answers = []
    for n in range(pos_strangers.MOST + 1):
        token = TOKEN_PREFIX + secrets.token_urlsafe(32)
        headers = {
            "Authorization": f"Bearer {token}",
            "X-Forwarded-For": f"198.51.100.{n}, {WORKER}, {EDGE}, {BALANCER}",
            "CF-Connecting-IP": WORKER,
        }
        answers.append(behind_render.get(SNAPSHOT, headers=headers).status_code)
    assert answers == [401] * pos_strangers.MOST + [429]
