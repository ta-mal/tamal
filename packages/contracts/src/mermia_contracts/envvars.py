"""Settings read from the environment: `TAMAL_<name>` first, the old `MERMIA_<name>` as a fallback.

TM-128 (S2). The hosted service still has only `MERMIA_DB_URL`, so the old name keeps working until
the host is switched; the fallback and this file go away in S6. Every read of these settings goes
through `read`, so the old spelling lives here and nowhere else. A fallback is logged once per
name, never the value.
"""

from __future__ import annotations

import logging
import os
from collections.abc import Mapping

_log = logging.getLogger(__name__)
_warned: set[str] = set()


def reset_warned() -> None:
    """Forget which fallbacks were already logged (tests)."""
    _warned.clear()


def read(name: str, environ: Mapping[str, str] | None = None) -> str | None:
    """`TAMAL_<name>`, else `MERMIA_<name>`, else None. An empty value counts as unset."""
    env = os.environ if environ is None else environ
    value = env.get(f"TAMAL_{name}")
    if value:
        return value
    old = env.get(f"MERMIA_{name}")
    if old:
        if name not in _warned:
            _warned.add(name)
            _log.warning("MERMIA_%s is the old name: set TAMAL_%s instead", name, name)
        return old
    return None
