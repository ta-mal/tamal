"""The address a caller is counted under by the address limits (#583): the pairing limits
(`devices.py`, `pairing_wait`) and the limit on unknown device tokens (`pos_strangers`).

Staging's path (#508, `render.yaml`): client → Cloudflare → Render's load balancer (10.x) →
Render's proxy (127.0.0.1) → uvicorn. Each hop appends the address it saw to `X-Forwarded-For`.
uvicorn (`--proxy-headers`, `--forwarded-allow-ips` = Render's hops and Cloudflare's published
ranges) sets `request.client` to the first entry, read from the right, that no trusted hop wrote.

That is forgeable by a caller that itself sends from Cloudflare's ranges, a Cloudflare Worker
for one: its own `X-Forwarded-For` is kept, Cloudflare appends the Worker's address (in its own
ranges, so trusted), and uvicorn walks on to the entry the Worker wrote. So the address is read
here instead, from what only the hops wrote:

- **The hop that reached Render.** `X-Forwarded-For` read from the right past Render's own hops
  (`RENDER_HOPS`): the next entry is the address that connected to Render's load balancer,
  written by Render, whatever the caller sent before it.
- **Cloudflare's word for its caller.** When that hop is in Cloudflare's ranges, Cloudflare's
  `CF-Connecting-IP` (one address, set by Cloudflare, not taken from the caller) is the
  caller's address. A Worker calling us from another Cloudflare account gets Cloudflare's one
  Workers address there (2a06:98c0:3600::103, Cloudflare's docs), so every Worker shares one
  count.
- **Otherwise uvicorn's.** No hop (a local run, a test), a hop outside Cloudflare (on Render,
  uvicorn's answer is that hop), an entry that is no address, or no single valid
  `CF-Connecting-IP`: `request.client.host`, as before #583. The last two are logged once per
  process (`caller_address.unreadable_forwarded_for`, `caller_address.no_cloudflare_header`):
  they mean the hops no longer write what this reads (Render no longer passes Cloudflare's
  header on, say), and a Worker could choose its address again.
- **Not covered.** A caller that reaches Render's load balancer from a Cloudflare address without
  going through Cloudflare's proxy (a Worker's raw TCP socket, if Render's ingress takes one)
  could write `CF-Connecting-IP` itself. Staging check on #583.

Reading `X-Forwarded-For` here is right only behind Render's proxy, which writes the entries at
its right end; `scripts/tests/test_deploy_config.py` keeps `--proxy-headers` on every service.
Run without a proxy in front, a caller could write those entries itself.
`CLOUDFLARE` must equal the Cloudflare part of `--forwarded-allow-ips` in `render.yaml` (a test
compares them); copied from https://www.cloudflare.com/ips/ on 2026-12-10.
"""

import ipaddress
import logging
import threading

from fastapi import Request

log = logging.getLogger(__name__)

Network = ipaddress.IPv4Network | ipaddress.IPv6Network
Address = ipaddress.IPv4Address | ipaddress.IPv6Address

RENDER_HOPS: tuple[Network, ...] = (
    ipaddress.ip_network("127.0.0.1/32"),
    ipaddress.ip_network("10.0.0.0/8"),
)
CLOUDFLARE: tuple[Network, ...] = tuple(
    ipaddress.ip_network(n)
    for n in (
        "173.245.48.0/20",
        "103.21.244.0/22",
        "103.22.200.0/22",
        "103.31.4.0/22",
        "141.101.64.0/18",
        "108.162.192.0/18",
        "190.93.240.0/20",
        "188.114.96.0/20",
        "197.234.240.0/22",
        "198.41.128.0/17",
        "162.158.0.0/15",
        "104.16.0.0/13",
        "104.24.0.0/14",
        "172.64.0.0/13",
        "131.0.72.0/22",
        "2400:cb00::/32",
        "2606:4700::/32",
        "2803:f800::/32",
        "2405:b500::/32",
        "2405:8100::/32",
        "2a06:98c0::/29",
        "2c0f:f248::/32",
    )
)

_warned: set[str] = set()
_warned_lock = threading.Lock()


def _fallback(client_host: str, reason: str, what: str) -> str:
    """uvicorn's address, which a caller from Cloudflare's ranges can choose: logged once per
    process and reason (never the addresses), so on-call sees the read stopped working."""
    with _warned_lock:
        first = reason not in _warned
        _warned.add(reason)
    if first:
        log.warning("caller_address.%s: %s; counting by uvicorn's address (#583)", reason, what)
    return client_host


def _address(text: str) -> Address | None:
    try:
        return ipaddress.ip_address(text.strip())
    except ValueError:
        return None


def _within(ip: Address, networks: tuple[Network, ...]) -> bool:
    return any(ip.version == n.version and ip in n for n in networks)


def resolve(client_host: str, forwarded_for: list[str], cf_connecting_ip: list[str]) -> str:
    """The counted address, from uvicorn's `client_host` and the raw header values (every
    `X-Forwarded-For` line, every `CF-Connecting-IP` line)."""
    if not forwarded_for:
        return client_host  # no proxy in front: a local run, a test
    hop: Address | None = None
    for entry in reversed(",".join(forwarded_for).split(",")):
        ip = _address(entry)
        if ip is None:  # not an address where a hop writes one: nothing to read
            return _fallback(client_host, "unreadable_forwarded_for", "an entry is no address")
        if not _within(ip, RENDER_HOPS):
            hop = ip
            break
    if hop is None or not _within(hop, CLOUDFLARE):
        return client_host
    caller = _address(cf_connecting_ip[0]) if len(cf_connecting_ip) == 1 else None
    if caller is None:
        return _fallback(
            client_host,
            "no_cloudflare_header",
            "a request came through Cloudflare without one valid CF-Connecting-IP",
        )
    return str(caller)


def caller_address(request: Request) -> str:
    """The address a caller is counted under (see the module): never one it can choose."""
    host = request.client.host if request.client else "unknown"
    return resolve(
        host,
        request.headers.getlist("x-forwarded-for"),
        request.headers.getlist("cf-connecting-ip"),
    )
