"""The settings of `/v1/pos/*` that come from the host's environment, read and checked in one place.

- `TAMAL_MIN_APP_VERSION`: the least app version that may take a snapshot or pull (default
  `0.1.0`). Up to four whole numbers of 1 to 6 digits, `1.4.0`.
- `TAMAL_POS_DB_CONNECTIONS`: how many database connections the POS routes may hold at once in
  this process (default 10). Past it a request answers `503` with `Retry-After`.
- `TAMAL_SERVER_SECRET_V<n>`: the server secret (`mermia_api.server_secret`).

`check_environment` runs when the service starts: a malformed value stops it there instead of
answering 500 later. A missing secret does not stop it: the POS routes answer 500 and the rest of
the API keeps serving.
"""

import os
import re
from collections.abc import Mapping

from mermia_api import server_secret

MIN_APP_VERSION_ENV = "TAMAL_MIN_APP_VERSION"
DEFAULT_MIN_APP_VERSION = "0.1.0"
MAX_CONNECTIONS_ENV = "TAMAL_POS_DB_CONNECTIONS"
DEFAULT_MAX_CONNECTIONS = 10
_MOST_CONNECTIONS = 500

_CORE = r"[0-9]{1,6}(?:\.[0-9]{1,6}){0,3}"
_SETTING = re.compile(_CORE)
# What an app may send: the numbers, then a semver pre-release or build tag that is not compared
# (`1.4.0-beta.2`, `1.4.0+57`). ASCII only: `str.isdigit` also takes `²`, which `int` refuses.
_HEADER = re.compile(rf"({_CORE})(?:[-+][0-9A-Za-z.-]{{1,64}})?")


def _numbers(core: str) -> tuple[int, ...]:
    return tuple(int(part) for part in core.split("."))


def app_version(header: str) -> tuple[int, ...] | None:
    """The numbers of an `X-Tamal-App-Version`, or None when it is not a version."""
    match = _HEADER.fullmatch(header)
    return _numbers(match.group(1)) if match else None


def at_least(version: tuple[int, ...], least: tuple[int, ...]) -> bool:
    """Whether `version` is `least` or newer, a missing part counting as 0: `1.4` is `1.4.0`."""
    width = max(len(version), len(least))
    return version + (0,) * (width - len(version)) >= least + (0,) * (width - len(least))


def min_app_version(environ: Mapping[str, str] | None = None) -> str:
    """The least app version that may sync, also sent in `PosSettings.min_app_version`."""
    # TODO: #306 `GET /v1/health` answers this same value as `min_app_version`.
    value = (os.environ if environ is None else environ).get(MIN_APP_VERSION_ENV)
    if value is None:
        return DEFAULT_MIN_APP_VERSION
    if not _SETTING.fullmatch(value):
        raise RuntimeError(f"{MIN_APP_VERSION_ENV} is not a version such as 1.4.0")
    return value


def min_app_numbers(environ: Mapping[str, str] | None = None) -> tuple[int, ...]:
    return _numbers(min_app_version(environ))


def max_connections(environ: Mapping[str, str] | None = None) -> int:
    value = (os.environ if environ is None else environ).get(MAX_CONNECTIONS_ENV)
    if value is None:
        return DEFAULT_MAX_CONNECTIONS
    if not (value.isascii() and value.isdigit() and 1 <= int(value) <= _MOST_CONNECTIONS):
        raise RuntimeError(f"{MAX_CONNECTIONS_ENV} is a whole number from 1 to {_MOST_CONNECTIONS}")
    return int(value)


def check_environment(environ: Mapping[str, str]) -> None:
    """Raise RuntimeError on a malformed POS setting or server secret (names only, no values)."""
    min_app_version(environ)
    max_connections(environ)
    if any(name.startswith(server_secret.ENV_PREFIX) for name in environ):
        server_secret.from_env(environ)
