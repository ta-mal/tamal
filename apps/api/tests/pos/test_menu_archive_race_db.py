"""#554: archiving a menu category or a modifier group never leaves an active item under it, even
when two people act at the same moment. Proven on two real connections (the MR-63 way,
costing/test_recipe_structure_concurrency.py): pgTAP runs in one transaction and cannot show a wait.

Each test holds A's write open, starts B on another connection, waits until B is visibly blocked on
a lock (`pg_locks`, B's own pid), then commits A. There is no sleep-based race: without the locks B
never waits (or waits only for the foreign key and then stores its write), and the test fails.

- An item is created into a category, then the category is archived with `PATCH is_active=false`:
  the archive waits for the item and is refused (23001, the route's 409). Before #554 it took
  `for no key update`, which does not wait for the item's foreign-key lock.
- A category or a group is being archived (PATCH or DELETE), then an item joins it (created into
  the category, moved into it, or linked to the group): the item write waits for the archive and
  is refused (22023, the route's 422), as when the archive committed first. Before #554 the item
  write read the flag without a lock and stored an active item under it.

The other order for DELETE (an item first, then the archive) already waited before #554 (its
`for update`), as did a group's PATCH and DELETE (#553); those cases are not repeated here.

Commits throwaway categories, a group and items in the seed's restaurant and removes them at the
end.
"""

import json
import time
from collections.abc import Callable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from pairing_rig import CENTRO, OWNER, TENANT

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]
LOCK_TIMEOUT = "-c lock_timeout=60s"  # a stuck lock fails the test instead of hanging it
BLOCKED_POLLS = 600
BLOCKED_STEP_S = 0.1
RESULT_TIMEOUT_S = 90
IN_USE = "23001"
REFUSED = "22023"


def one(conn: Conn, sql: str, args: tuple[Any, ...] = ()) -> Any:
    row = conn.execute(sql, args).fetchone()
    assert row is not None
    return row[0]


class Scratch:
    """Two categories and a group of the seed's tenant; an active Centro item in the first category
    (`item`) and one in the second (`mover`)."""

    def __init__(self, url: str) -> None:
        self.url = url
        self.category, self.other, self.group = uuid4(), uuid4(), uuid4()
        self.item, self.mover = uuid4(), uuid4()
        self.made: list[UUID] = []
        """Items the tests create through app.create_menu_item."""

    def make(self) -> None:
        with psycopg.connect(self.url, autocommit=True) as a:
            a.execute("set session_replication_role = replica")
            for category in (self.category, self.other):
                a.execute(
                    "insert into public.menu_category (id, tenant_id, name) values (%s, %s, %s)",
                    (category, TENANT, f"Prueba #554 {category}"),
                )
            a.execute(
                "insert into public.modifier_group (id, tenant_id, name) values (%s, %s, %s)",
                (self.group, TENANT, f"Prueba #554 {self.group}"),
            )
            for item, category in ((self.item, self.category), (self.mover, self.other)):
                a.execute(
                    """insert into public.menu_item
                         (id, tenant_id, location_id, name, category_id, kind)
                       values (%s, %s, %s, %s, %s, 'dish')""",
                    (item, TENANT, CENTRO, f"Prueba #554 {item}", category),
                )

    def cleanup(self) -> None:
        items = [self.item, self.mover, *self.made]
        with psycopg.connect(self.url, autocommit=True) as a:
            a.execute("set session_replication_role = replica")
            for table in ("audit_log", "sync_change"):
                a.execute(
                    f"delete from public.{table} where tenant_id = %s and entity_id = any(%s)",
                    (TENANT, [*items, self.category, self.other, self.group]),
                )
            for table in (
                "menu_item_price",
                "menu_item_location",
                "menu_item_modifier_group",
                "menu_item_min_weight_change",
            ):
                a.execute(f"delete from public.{table} where menu_item_id = any(%s)", (items,))
            a.execute("delete from public.menu_item where id = any(%s)", (items,))
            a.execute("delete from public.modifier_group where id = %s", (self.group,))
            a.execute(
                "delete from public.menu_category where id = any(%s)",
                ([self.category, self.other],),
            )


@pytest.fixture
def scratch(db_url: str) -> Iterator[Scratch]:
    s = Scratch(db_url)
    try:
        s.make()  # inside the try: a half-made scratch is still removed
        yield s
    finally:
        s.cleanup()


def as_owner(conn: Conn) -> None:
    """Rodrigo, the seed's owner, on an account session, for this transaction."""
    claims = {
        "sub": str(uuid4()),
        "role": "authenticated",
        "tenant_id": str(TENANT),
        "app_user_id": str(OWNER),
        "app_role": "owner",
        "session": "account",
        "location_ids": None,
    }
    conn.execute("select set_config('request.jwt.claims', %s, true)", (json.dumps(claims),))
    conn.execute("set local role authenticated")


def create_item(s: Scratch) -> Callable[[Conn], Any]:
    def step(c: Conn) -> Any:
        as_owner(c)
        body = {"name": f"Prueba #554 {uuid4()}", "category_id": str(s.category), "price": 10000}
        made = one(c, "select app.create_menu_item(%s::jsonb, %s)", (json.dumps(body), CENTRO))
        s.made.append(made)
        return made

    return step


def move_item(s: Scratch) -> Callable[[Conn], Any]:
    """The mover, from the second category into the first."""

    def step(c: Conn) -> Any:
        as_owner(c)
        body = {"category_id": str(s.category)}
        return one(
            c,
            "select outcome from app.update_menu_item(%s, %s::jsonb, null, null)",
            (s.mover, json.dumps(body)),
        )

    return step


def link_group(s: Scratch) -> Callable[[Conn], Any]:
    def step(c: Conn) -> Any:
        as_owner(c)
        body = {"modifier_group_ids": [str(s.group)]}
        return one(
            c,
            "select outcome from app.update_menu_item(%s, %s::jsonb, null, null)",
            (s.item, json.dumps(body)),
        )

    return step


ARCHIVE_CATEGORY = {
    "patch": "select outcome from app.update_menu_category(%s, '{\"is_active\": false}', null)",
    "delete": "select changed from app.archive_menu_category(%s)",
}
ARCHIVE_GROUP = {
    "patch": "select outcome from app.update_modifier_group(%s, '{\"is_active\": false}', null)",
    "delete": "select changed from app.archive_modifier_group(%s)",
}


def archive(sql: str, target: UUID) -> Callable[[Conn], Any]:
    def step(c: Conn) -> Any:
        as_owner(c)
        return one(c, sql, (target,))

    return step


def wait_until_blocked(url: str, pid: int, outcome: Future[Any]) -> None:
    """Return once backend `pid` waits for a lock. Fails if B finishes first: it was never
    serialized behind A."""
    with psycopg.connect(url, autocommit=True) as watcher:
        for _ in range(BLOCKED_POLLS):
            if one(watcher, "select count(*) from pg_locks where pid = %s and not granted", (pid,)):
                return
            if outcome.done():
                pytest.fail(f"B finished without waiting for A: {outcome.result()!r}")
            time.sleep(BLOCKED_STEP_S)
    pytest.fail("B never waited for A")


def b_behind_a(
    url: str, a_step: Callable[[Conn], Any], b_step: Callable[[Conn], Any]
) -> tuple[Any, Any]:
    """Run `a_step` and keep A's transaction open; run `b_step` on its own connection; commit A once
    B waits for it. Returns A's result and B's (or the error B ended with)."""
    a = psycopg.connect(url, options=LOCK_TIMEOUT)
    b = psycopg.connect(url, options=LOCK_TIMEOUT)

    def work() -> Any:
        try:
            result = b_step(b)
            b.commit()
            return result
        except psycopg.Error as err:
            b.rollback()
            return err

    try:
        a_result = a_step(a)
        with ThreadPoolExecutor(1) as pool:
            outcome = pool.submit(work)
            try:
                wait_until_blocked(url, b.info.backend_pid, outcome)
            except BaseException:
                a.rollback()  # so B is not left waiting on A while the pool shuts down
                raise
            a.commit()
            return a_result, outcome.result(timeout=RESULT_TIMEOUT_S)
    finally:
        a.rollback()
        a.close()
        b.close()


def active_items_under_archived_category(url: str, s: Scratch) -> int:
    with psycopg.connect(url) as c:
        return int(
            one(
                c,
                """select count(*) from public.menu_item i
                   join public.menu_category mc
                     on mc.tenant_id = i.tenant_id and mc.id = i.category_id
                   where mc.id = %s and not mc.is_active and i.is_active""",
                (s.category,),
            )
        )


def active_items_under_archived_group(url: str, s: Scratch) -> int:
    with psycopg.connect(url) as c:
        return int(
            one(
                c,
                """select count(*) from public.menu_item_modifier_group mg
                   join public.modifier_group g on g.tenant_id = mg.tenant_id and g.id = mg.group_id
                   join public.menu_item i on i.tenant_id = mg.tenant_id and i.id = mg.menu_item_id
                   where g.id = %s and not g.is_active and i.is_active""",
                (s.group,),
            )
        )


def is_active(url: str, table: str, row_id: UUID) -> bool:
    with psycopg.connect(url) as c:
        return bool(one(c, f"select is_active from public.{table} where id = %s", (row_id,)))


def archive_scratch_item(url: str, s: Scratch) -> None:
    """The scratch item is the category's only active item: archived, the category is unused."""
    with psycopg.connect(url) as c:
        c.execute("update public.menu_item set is_active = false where id = %s", (s.item,))


def test_a_patch_archive_waits_for_an_item_created_into_the_category_and_is_refused(
    db_url: str, scratch: Scratch
) -> None:
    archive_scratch_item(db_url, scratch)  # so only A's new item keeps the category in use
    item, err = b_behind_a(
        db_url, create_item(scratch), archive(ARCHIVE_CATEGORY["patch"], scratch.category)
    )
    assert isinstance(err, psycopg.Error), err
    assert err.sqlstate == IN_USE, err
    assert is_active(db_url, "menu_category", scratch.category)
    assert is_active(db_url, "menu_item", item)


JOIN_CATEGORY = {"create": create_item, "move": move_item}


@pytest.mark.parametrize("join", ["create", "move"])
@pytest.mark.parametrize("how", ["patch", "delete"])
def test_an_item_joining_a_category_being_archived_waits_and_is_refused(
    db_url: str, scratch: Scratch, how: str, join: str
) -> None:
    archive_scratch_item(db_url, scratch)  # so the category is free to archive
    archived, err = b_behind_a(
        db_url, archive(ARCHIVE_CATEGORY[how], scratch.category), JOIN_CATEGORY[join](scratch)
    )
    assert archived in ("changed", True), archived
    assert isinstance(err, psycopg.Error), err
    assert err.sqlstate == REFUSED, err
    assert err.diag.message_detail == "category_id"
    assert not is_active(db_url, "menu_category", scratch.category)
    assert active_items_under_archived_category(db_url, scratch) == 0


@pytest.mark.parametrize("how", ["patch", "delete"])
def test_an_item_linked_to_a_group_being_archived_waits_and_is_refused(
    db_url: str, scratch: Scratch, how: str
) -> None:
    archived, err = b_behind_a(
        db_url, archive(ARCHIVE_GROUP[how], scratch.group), link_group(scratch)
    )
    assert archived in ("changed", True), archived
    assert isinstance(err, psycopg.Error), err
    assert err.sqlstate == REFUSED, err
    assert err.diag.message_detail == "modifier_group_ids"
    assert not is_active(db_url, "modifier_group", scratch.group)
    assert active_items_under_archived_group(db_url, scratch) == 0
