"""#392: a move of the Tamal start date that commits between the loader's own check and
`app.apply_batch` gives a rejected batch with the Spanish issue, not an exception.

The loader reads the location's cut-over date and pending re-count without a lock
(`loader._after_cutover`); the database decides under the location's cut-over lock (trigger
`pos_sales_sr_guard`, SQLSTATE 55000). A date set, or a re-count started, in between used to
escape `load()` as an exception with an English message. The race is simulated on the test's own
connection: the change is written right after the loader's check has read nothing.
"""

import os
from collections.abc import Callable, Iterator
from typing import Any

import psycopg
import pytest
from test_loader import CENTRO_ITEMS, DAY, PASTOR, cutover, item_net, pending, report, status

from mermia_api.ingestion import loader
from mermia_contracts.batch import NormalizedBatch

pytestmark = pytest.mark.db


@pytest.fixture
def conn() -> Iterator[psycopg.Connection[Any]]:
    """As test_loader's: one transaction, rolled back."""
    url = os.environ.get("MERMIA_DB_URL")
    if not url:
        pytest.skip("MERMIA_DB_URL is not set")
    with psycopg.connect(url) as c, c.transaction(force_rollback=True):
        yield c


def _changes_after_the_check(
    monkeypatch: pytest.MonkeyPatch, change: Callable[[psycopg.Connection[Any]], None]
) -> None:
    """The loader's first `_after_cutover` reads nothing; `change` then commits (as another
    request would) before `apply_batch`. Later calls are the real check."""
    real = loader._after_cutover
    calls: list[int] = []

    def check(
        c: psycopg.Connection[Any], tenant: Any, location: Any, batch: NormalizedBatch
    ) -> list[Any]:
        found = real(c, tenant, location, batch)
        if not calls:
            assert found == []
            change(c)
        calls.append(1)
        return found

    monkeypatch.setattr(loader, "_after_cutover", check)


def test_a_start_date_set_between_the_check_and_the_apply_rejects_the_batch(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    _changes_after_the_check(monkeypatch, lambda c: cutover(c, "2026-10-12"))

    r = loader.load(
        conn, report("12/10/2026", PASTOR), source_id=CENTRO_ITEMS, expected_day=DAY(2026, 10, 12)
    )

    assert (r.status, [i.code for i in r.issues]) == ("rejected", ["period.after_cutover"])
    assert "vienen de Tamal" in r.issues[0].message_es
    assert status(conn, r.batch_id) == "rejected"
    assert item_net(conn, "2026-10-12") is None
    stored = conn.execute(
        "select code from public.import_issue where batch_id = %s", (r.batch_id,)
    ).fetchall()
    assert [row[0] for row in stored] == ["period.after_cutover"]


def test_a_re_count_started_between_the_check_and_the_apply_rejects_the_batch(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    _changes_after_the_check(monkeypatch, lambda c: pending(c, "2026-10-12", "2026-10-20"))

    r = loader.load(
        conn, report("12/10/2026", PASTOR), source_id=CENTRO_ITEMS, expected_day=DAY(2026, 10, 12)
    )

    assert (r.status, [i.code for i in r.issues]) == ("rejected", ["period.cutover_pending"])
    assert "Estoy recalculando" in r.issues[0].message_es
    # no time promise (#392): the hourly job may take up to an hour to finish the re-count
    assert r.issues[0].message_es.endswith("Vuelve a subirlo en un rato.")
    assert "minutos" not in r.issues[0].message_es
    assert status(conn, r.batch_id) == "rejected"
    assert item_net(conn, "2026-10-12") is None


def test_a_rejected_batch_is_not_a_duplicate_so_a_re_send_loads_again(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Once the move is undone the same file loads: a rejected batch is not among the open ones."""
    _changes_after_the_check(monkeypatch, lambda c: pending(c, "2026-10-12", "2026-10-20"))
    batch = report("12/10/2026", PASTOR)
    first = loader.load(conn, batch, source_id=CENTRO_ITEMS, expected_day=DAY(2026, 10, 12))
    assert first.status == "rejected"
    conn.execute("delete from public.pos_sales_cutover_pending")  # the re-count finished

    again = loader.load(conn, batch, source_id=CENTRO_ITEMS, expected_day=DAY(2026, 10, 12))

    assert (again.status, again.duplicate) == ("applied", False)
    assert item_net(conn, "2026-10-12") == 65000


def test_a_re_count_that_finishes_before_the_re_read_still_rejects_the_batch(
    conn: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    """#400: the guard refused (a re-count held the lock), and by the re-read it is done and the
    row gone: reject with the generic pending issue (a re-send loads), never raise the 55000."""
    _changes_after_the_check(monkeypatch, lambda c: pending(c, "2026-10-12", "2026-10-20"))
    first_check = loader._after_cutover  # the wrapper above: it reads for real
    reads: list[int] = []

    def finished(
        c: psycopg.Connection[Any], tenant: Any, location: Any, batch: NormalizedBatch
    ) -> list[Any]:
        reads.append(1)
        if len(reads) == 1:
            return first_check(c, tenant, location, batch)
        return []  # the re-read after the refusal finds nothing

    monkeypatch.setattr(loader, "_after_cutover", finished)

    r = loader.load(
        conn, report("12/10/2026", PASTOR), source_id=CENTRO_ITEMS, expected_day=DAY(2026, 10, 12)
    )

    assert (r.status, [i.code for i in r.issues]) == ("rejected", ["period.cutover_pending"])
    assert "Vuelve a subirlo" in r.issues[0].message_es
    assert status(conn, r.batch_id) == "rejected"
    assert item_net(conn, "2026-10-12") is None
