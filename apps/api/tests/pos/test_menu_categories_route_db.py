"""TM-154: the back office reads and changes menu categories on the real API
(`/v1/menu/categories`, contract v0.22), against the database.

Rodrigo, the owner, adds "Postres" (`201`, one audit row, the same Idempotency-Key replays the
answer) and a subcategory; the devices' next pull holds both. A rename bumps the version and audits
only what changed; the same values again change nothing. A stale `version` is `409
version_conflict`. A parent of another tenant, the category itself or one below it is `422
parent_id`. Archiving a category with active items or subcategories is `409 conflict` and changes
nothing; once empty it is archived (`204`), leaves the devices' snapshot and stays readable with
`include_inactive`. Lupita, manager of Centro only, may read but not change a category every
location shares (`403`); another tenant's is `404`.

The item criteria of the same ticket are covered where the item routes are: past prices stay in
supabase/tests/63_menu_item_writes.test.sql ("the old price ends yesterday and the new one starts
today"), and an archived item leaves the list and the snapshot while its row stays in
test_menu_items_create_read_db.py::test_archiving_hides_the_special_and_is_audited_once.
"""

from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from menu_rig import Menu, error, menu_rig
from pairing_rig import CENTRO, MANAGER, OWNER, TENANT

pytestmark = pytest.mark.db

URL = "/v1/menu/categories"


class Cats:
    def __init__(self, m: Menu) -> None:
        self.m = m
        self.made: list[UUID] = []
        self.users: list[UUID] = [OWNER, MANAGER]
        self.other_tenant = uuid4()
        self.theirs = uuid4()
        a = m.qr.admin
        a.execute("set session_replication_role = replica")
        a.execute(
            "insert into public.tenant (id, name) values (%s, %s)",
            (self.other_tenant, f"TM-154 {self.other_tenant}"),
        )
        a.execute(
            "insert into public.menu_category (id, tenant_id, name) values (%s, %s, 'Ajena')",
            (self.theirs, self.other_tenant),
        )
        a.execute("set session_replication_role = origin")

    def create(self, user: UUID, body: dict[str, Any], key: str | None = None) -> Any:
        headers = {"Idempotency-Key": key} if key else {}
        answer = self.m.qr.api.post(URL, json=body, headers={**self.m.qr.bearer(user), **headers})
        if answer.status_code == 201:
            made = UUID(answer.json()["id"])
            if made not in self.made:  # a replayed key answers 201 with the same id
                self.made.append(made)
        return answer

    def made_ok(self, name: str, **extra: Any) -> UUID:
        answer = self.create(OWNER, {"name": name, **extra})
        assert answer.status_code == 201, answer.text
        return UUID(answer.json()["id"])

    def audits(self, category: UUID) -> list[tuple[Any, ...]]:
        return self.m.qr.admin.execute(
            "select action, before, after from public.audit_log"
            " where tenant_id = %s and entity_id = %s order by ts, id",
            (TENANT, category),
        ).fetchall()

    def held(self, category: UUID) -> bool:
        row = self.m.qr.admin.execute(
            "select count(*) from app.pos_sync_members(%s, %s) where entity_id = %s",
            (TENANT, CENTRO, category),
        ).fetchone()
        return bool(row and row[0])

    def cleanup(self) -> None:
        a = self.m.qr.admin
        ids = [*self.made, self.theirs]
        a.execute("set session_replication_role = replica")
        a.execute("delete from public.api_idempotency_key where user_id = any(%s)", (self.users,))
        a.execute("delete from public.audit_log where entity_id = any(%s)", (ids,))
        a.execute("delete from public.sync_change where entity_id = any(%s)", (ids,))
        a.execute("delete from public.menu_category where id = any(%s)", (ids,))
        a.execute("delete from public.tenant where id = %s", (self.other_tenant,))
        a.execute("set session_replication_role = origin")


@pytest.fixture
def m(db_url: str) -> Iterator[Menu]:
    with menu_rig(db_url) as made:
        yield made


@pytest.fixture
def cats(m: Menu) -> Iterator[Cats]:
    made = Cats(m)
    try:
        yield made
    finally:
        made.cleanup()  # FKs are off in cleanup (replica mode), so the order against the rig's items is free


def test_the_owner_adds_postres_and_a_subcategory_and_the_devices_get_them(cats: Cats) -> None:
    m = cats.m
    key = f"postres-{uuid4()}"
    first = cats.create(OWNER, {"name": "Postres", "sort_order": 7}, key=key)
    assert first.status_code == 201, first.text
    again = cats.create(OWNER, {"name": "Postres", "sort_order": 7}, key=key)
    assert again.json() == first.json() and len(cats.made) == 1, "the key replays the answer"
    got = first.json()
    assert (got["name"], got["sort_order"], got["is_active"], got["version"], got["parent_id"]) == (
        "Postres", 7, True, 1, None,
    )  # fmt: skip
    (audit,) = cats.audits(UUID(got["id"]))
    assert audit[0] == "menu_category.created"
    child = cats.made_ok("Helados", parent_id=got["id"])
    assert cats.held(UUID(got["id"])) and cats.held(child), "in the next pull"
    pulls = m.qr.one("select count(*) from public.sync_change where entity_id = %s", (got["id"],))
    assert pulls >= 1, "the cursor moved"
    assert m.call("GET", f"{URL}/{child}", OWNER).json()["parent_id"] == got["id"]
    assert m.call("GET", f"{URL}/{got['id']}", MANAGER).json() == got, "every role reads"


def test_a_rename_bumps_the_version_and_the_same_values_again_change_nothing(cats: Cats) -> None:
    m = cats.m
    cat = cats.made_ok("Botanas")
    url = f"{URL}/{cat}"
    r = m.call("PATCH", url, OWNER, json={"name": "Entradas", "version": 1})
    assert (r.status_code, r.json()["name"], r.json()["version"]) == (200, "Entradas", 2), r.text
    same = m.call("PATCH", url, OWNER, json={"name": "Entradas"})
    assert (same.status_code, same.json()["version"]) == (200, 2)
    actions = [a[0] for a in cats.audits(cat)]
    assert actions == ["menu_category.created", "menu_category.updated"]
    assert cats.audits(cat)[1][1:] == ({"name": "Botanas"}, {"name": "Entradas"})
    stale = m.call("PATCH", url, OWNER, json={"name": "Otra", "version": 1})
    assert error(stale)[:2] == (409, "version_conflict")
    assert m.call("GET", url, OWNER).json()["name"] == "Entradas"
    for bad in ({"name": None}, {"is_active": None}, {"sort_order": None}):
        assert error(m.call("PATCH", url, OWNER, json=bad))[:2] == (422, "validation_error")


def test_a_parent_must_be_the_tenants_and_never_a_loop(cats: Cats) -> None:
    m = cats.m
    top = cats.made_ok("Arriba")
    mid = cats.made_ok("Medio", parent_id=str(top))
    low = cats.made_ok("Abajo", parent_id=str(mid))
    for parent in (cats.theirs, uuid4()):
        body = {"name": "Mala", "parent_id": str(parent)}
        assert error(cats.create(OWNER, body)) == (422, "validation_error", ["parent_id"])
    for victim, parent in ((top, top), (top, low), (top, mid)):
        r = m.call("PATCH", f"{URL}/{victim}", OWNER, json={"parent_id": str(parent)})
        assert error(r) == (422, "validation_error", ["parent_id"]), (victim, parent)
    r = m.call("PATCH", f"{URL}/{low}", OWNER, json={"parent_id": str(top)})
    assert r.status_code == 200 and r.json()["parent_id"] == str(top)
    r = m.call("PATCH", f"{URL}/{low}", OWNER, json={"parent_id": None})
    assert r.status_code == 200 and r.json()["parent_id"] is None


def test_archiving_a_category_in_use_is_409_and_an_empty_one_leaves_the_snapshot(
    cats: Cats,
) -> None:
    m = cats.m
    parent = cats.made_ok("Bebidas")
    child = cats.made_ok("Aguas", parent_id=str(parent))
    refused = m.call("DELETE", f"{URL}/{parent}", OWNER)
    assert error(refused)[:2] == (409, "conflict")
    assert refused.json()["error"]["message_es"]
    assert m.call("GET", f"{URL}/{parent}", OWNER).json()["is_active"] is True
    patch = m.call("PATCH", f"{URL}/{parent}", OWNER, json={"is_active": False})
    assert error(patch)[:2] == (409, "conflict"), "the same rule through a PATCH"

    body = {"name": "Agua", "category_id": str(child), "price": 3000}
    item = m.qr.api.post("/v1/menu/items", json=body, headers=m.qr.bearer(OWNER))
    assert item.status_code == 201, item.text
    m.made.append(UUID(item.json()["id"]))
    assert error(m.call("DELETE", f"{URL}/{child}", OWNER))[:2] == (409, "conflict")
    assert m.call("DELETE", f"/v1/menu/items/{item.json()['id']}", OWNER).status_code == 204

    assert cats.held(child)
    assert m.call("DELETE", f"{URL}/{child}", OWNER).status_code == 204
    assert m.call("DELETE", f"{URL}/{child}", OWNER).status_code == 204
    assert [a[0] for a in cats.audits(child)] == ["menu_category.created", "menu_category.archived"]
    assert not cats.held(child), "gone from the snapshot"
    assert m.call("DELETE", f"{URL}/{parent}", OWNER).status_code == 204
    assert not cats.held(parent)

    def ids(query: str) -> set[str]:
        found: set[str] = set()
        cursor = ""
        while True:
            body = m.call("GET", f"{URL}?limit=200{query}{cursor}", OWNER).json()
            found |= {x["id"] for x in body["items"]}
            if body["next_cursor"] is None:
                return found
            cursor = f"&cursor={body['next_cursor']}"

    assert str(child) not in ids("") and str(child) in ids("&include_inactive=true")
    back = m.call("PATCH", f"{URL}/{child}", OWNER, json={"is_active": True})
    assert error(back)[:2] == (422, "validation_error"), "its parent is archived"


def test_a_manager_of_one_location_reads_but_does_not_change_shared_categories(cats: Cats) -> None:
    m = cats.m
    cat = cats.made_ok("Compartida")
    assert error(cats.create(MANAGER, {"name": "Mía"}))[:2] == (403, "forbidden")
    assert error(m.call("PATCH", f"{URL}/{cat}", MANAGER, json={"name": "X"}))[:2] == (
        403, "forbidden",
    )  # fmt: skip
    assert error(m.call("DELETE", f"{URL}/{cat}", MANAGER))[:2] == (403, "forbidden")
    assert m.call("GET", f"{URL}/{cat}", MANAGER).status_code == 200
    assert m.call("GET", f"{URL}/{cat}", OWNER).json()["name"] == "Compartida"


def test_another_tenants_or_an_unknown_category_is_404(cats: Cats) -> None:
    m = cats.m
    for target in (cats.theirs, uuid4()):
        for method, body in (("GET", None), ("PATCH", {"name": "X"}), ("DELETE", None)):
            kw = {"json": body} if body else {}
            r = m.call(method, f"{URL}/{target}", OWNER, **kw)
            assert error(r)[:2] == (404, "not_found"), (method, target)
    name = m.qr.one("select name from public.menu_category where id = %s", (cats.theirs,))
    assert name == "Ajena"
