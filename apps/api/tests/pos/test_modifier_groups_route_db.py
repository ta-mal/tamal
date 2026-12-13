"""TM-155: the back office reads and changes modifier groups on the real API
(`/v1/menu/modifier-groups`, contract v0.22), against the database.

The owner makes a group with options (`min_select` 1: required in the devices' snapshot
document), one with an ingredient effect that stays in `modifier_option_effect` for SQL (#182). A
PATCH edits an option by id, creates one without id and archives the one left out; the same values
again change nothing and write no audit row. `min_select <= max_select <= active options` and an
ingredient of another tenant are `422`. A group active items use cannot be archived (`409`, nothing
changes). Roles without `costing.read` read the group without its effects; a manager of one
location may read but not write.
"""

from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from menu_rig import Menu, error, menu_rig
from pairing_rig import CENTRO, MANAGER, OWNER, TENANT

pytestmark = pytest.mark.db

URL = "/v1/menu/modifier-groups"


class Groups:
    def __init__(self, m: Menu) -> None:
        self.m = m
        self.made: list[UUID] = []
        self.users: list[UUID] = [OWNER, MANAGER]
        self.run = uuid4().hex[:8]
        self.tenant2 = uuid4()
        self.ingredient, self.theirs = uuid4(), uuid4()
        a = m.qr.admin
        a.execute("set session_replication_role = replica")
        a.execute(
            "insert into public.tenant (id, name) values (%s, %s)",
            (self.tenant2, f"TM-155 {self.run}"),
        )
        for ing, tenant in ((self.ingredient, TENANT), (self.theirs, self.tenant2)):
            a.execute(
                "insert into public.ingredient (id, tenant_id, name, base_unit)"
                " values (%s, %s, %s, 'ml')",
                (ing, tenant, f"TM-155 leche {self.run}"),
            )
        a.execute("set session_replication_role = origin")

    def body(self, **extra: Any) -> dict[str, Any]:
        options = [
            {"name": f"Queso {self.run}", "price_delta": 1500},
            {"name": f"Tocino {self.run}"},
        ]
        return {"name": f"Extras {self.run}", "max_select": 2, "options": options, **extra}

    def create(self, user: UUID, body: dict[str, Any], key: str | None = None) -> Any:
        headers = {"Idempotency-Key": key} if key else {}
        answer = self.m.qr.api.post(URL, json=body, headers={**self.m.qr.bearer(user), **headers})
        if answer.status_code == 201:
            made = UUID(answer.json()["id"])
            if made not in self.made:  # a replayed key answers 201 with the same id
                self.made.append(made)
        return answer

    def made_ok(self, body: dict[str, Any]) -> dict[str, Any]:
        answer = self.create(OWNER, body)
        assert answer.status_code == 201, answer.text
        got: dict[str, Any] = answer.json()
        return got

    def audits(self, group: UUID) -> list[tuple[Any, ...]]:
        return self.m.qr.admin.execute(
            "select action, before, after from public.audit_log"
            " where tenant_id = %s and entity_id = %s order by ts, id",
            (TENANT, group),
        ).fetchall()

    def held(self, group: UUID) -> bool:
        row = self.m.qr.admin.execute(
            "select count(*) from app.pos_sync_members(%s, %s) where entity_id = %s",
            (TENANT, CENTRO, group),
        ).fetchone()
        return bool(row and row[0])

    def cleanup(self) -> None:
        a = self.m.qr.admin
        a.execute("set session_replication_role = replica")
        options = "(select id from public.modifier_option where group_id = any(%s))"
        a.execute(
            f"delete from public.modifier_option_effect where option_id in {options}", (self.made,)
        )
        a.execute("delete from public.modifier_option where group_id = any(%s)", (self.made,))
        a.execute(
            "delete from public.menu_item_modifier_group where group_id = any(%s)", (self.made,)
        )
        a.execute("delete from public.api_idempotency_key where user_id = any(%s)", (self.users,))
        a.execute("delete from public.audit_log where entity_id = any(%s)", (self.made,))
        a.execute("delete from public.sync_change where entity_id = any(%s)", (self.made,))
        a.execute("delete from public.modifier_group where id = any(%s)", (self.made,))
        a.execute(
            "delete from public.ingredient where id = any(%s)", ([self.ingredient, self.theirs],)
        )
        a.execute("delete from public.tenant where id = %s", (self.tenant2,))
        a.execute("set session_replication_role = origin")


@pytest.fixture
def m(db_url: str) -> Iterator[Menu]:
    with menu_rig(db_url) as made:
        yield made


@pytest.fixture
def g(m: Menu) -> Iterator[Groups]:
    made = Groups(m)
    try:
        yield made
    finally:
        made.cleanup()  # FKs are off in cleanup (replica mode): the order is free


def test_a_required_group_with_an_effect_is_created_audited_and_replayed(g: Groups) -> None:
    m = g.m
    effect = {"ingredient_id": str(g.ingredient), "qty_delta": "30"}
    body = g.body(min_select=1)
    body["options"][0]["ingredient_effects"] = [effect]
    key = f"grupo-{uuid4()}"
    first = g.create(OWNER, body, key=key)
    assert first.status_code == 201, first.text
    again = g.create(OWNER, body, key=key)
    assert again.json() == first.json() and len(g.made) == 1, "the key replays the answer"
    got = first.json()
    assert (got["min_select"], got["max_select"], got["version"], got["is_active"]) == (
        1,
        2,
        1,
        True,
    )
    queso = next(o for o in got["options"] if o["price_delta"] == 1500)
    assert [(e["ingredient_id"], float(e["qty_delta"])) for e in queso["ingredient_effects"]] == [
        (str(g.ingredient), 30.0)
    ]
    group = UUID(got["id"])
    stored = m.qr.one(
        "select qty_delta from public.modifier_option_effect where option_id = %s", (queso["id"],)
    )
    assert float(stored) == 30.0, "readable by SQL for inventory"
    (audit,) = g.audits(group)
    assert audit[0] == "modifier_group.created"
    assert g.held(group), "in the devices' next pull"
    assert m.qr.one("select min_select from public.modifier_group where id = %s", (group,)) == 1
    assert m.call("GET", f"{URL}/{group}", OWNER).json() == got
    ids = []
    cursor = ""
    while True:
        page = m.call("GET", f"{URL}?limit=200{cursor}", OWNER).json()
        ids += [x["id"] for x in page["items"]]
        if page["next_cursor"] is None:
            break
        cursor = f"&cursor={page['next_cursor']}"
    assert got["id"] in ids


def test_the_effects_are_costing_data(g: Groups) -> None:
    m = g.m
    body = g.body()
    body["options"][0]["ingredient_effects"] = [
        {"ingredient_id": str(g.ingredient), "qty_delta": "-1"}
    ]
    group = g.made_ok(body)["id"]
    support, cashier = m.qr.cashier("support"), m.qr.cashier()
    for user, sees in ((OWNER, True), (support, True), (cashier, False)):
        got = m.call("GET", f"{URL}/{group}", user).json()
        effects = [e for o in got["options"] for e in o["ingredient_effects"]]
        assert bool(effects) is sees, user


def test_a_patch_edits_by_id_creates_without_and_archives_what_is_left_out(g: Groups) -> None:
    m = g.m
    made = g.made_ok(g.body())
    url = f"{URL}/{made['id']}"
    queso, tocino = made["options"]
    new = {"name": "Aguacate", "price_delta": 2000}
    r = m.call(
        "PATCH",
        url,
        OWNER,
        json={"max_select": 1, "version": 1, "options": [{**queso, "name": "Queso extra"}, new]},
    )
    assert r.status_code == 200, r.text
    got = r.json()
    assert got["version"] == 2 and got["max_select"] == 1
    by_name = {o["name"]: o for o in got["options"]}
    assert by_name["Queso extra"]["id"] == queso["id"] and by_name["Queso extra"]["is_active"]
    assert (
        by_name[tocino["name"]]["id"] == tocino["id"] and not by_name[tocino["name"]]["is_active"]
    )
    assert by_name["Aguacate"]["is_active"] and by_name["Aguacate"]["price_delta"] == 2000

    same = m.call(
        "PATCH", url, OWNER, json={"options": [by_name["Queso extra"], by_name["Aguacate"]]}
    )
    assert (same.status_code, same.json()["version"]) == (200, 2), "same values: no change"
    assert [a[0] for a in g.audits(UUID(made["id"]))] == [
        "modifier_group.created",
        "modifier_group.updated",
    ]
    stale = m.call("PATCH", url, OWNER, json={"name": "Otro", "version": 1})
    assert error(stale)[:2] == (409, "version_conflict")
    # an effect added to an existing option, then removed
    effect = {"ingredient_id": str(g.ingredient), "qty_delta": "2.5"}
    opts = [{**by_name["Queso extra"], "ingredient_effects": [effect]}, by_name["Aguacate"]]
    added = m.call("PATCH", url, OWNER, json={"options": opts}).json()
    assert added["version"] == 3
    assert sum(len(o["ingredient_effects"]) for o in added["options"]) == 1
    cleared = m.call(
        "PATCH", url, OWNER, json={"options": [by_name["Queso extra"], by_name["Aguacate"]]}
    )
    assert sum(len(o["ingredient_effects"]) for o in cleared.json()["options"]) == 0
    for bad in ({"name": None}, {"options": None}, {"is_active": None}):
        assert error(m.call("PATCH", url, OWNER, json=bad))[:2] == (422, "validation_error")


def test_the_rules_of_a_group_and_its_ingredients_are_422(g: Groups) -> None:
    m = g.m
    for extra in ({"min_select": 3}, {"max_select": 3}):  # min > max; max > the 2 active options
        r = g.create(OWNER, g.body(**extra))
        assert error(r)[:2] == (422, "validation_error"), extra
    for ing in (g.theirs, uuid4()):
        body = g.body()
        body["options"][0]["ingredient_effects"] = [{"ingredient_id": str(ing), "qty_delta": "1"}]
        assert error(g.create(OWNER, body)) == (422, "validation_error", ["options"])
    made = g.made_ok(g.body())
    url = f"{URL}/{made['id']}"
    foreign = {"id": str(uuid4()), "name": "Ajena"}
    assert error(m.call("PATCH", url, OWNER, json={"options": [foreign, made["options"][0]]}))[
        2
    ] == ["options"]
    # an option of another group (same tenant) or of another tenant is not editable here
    other = g.made_ok(g.body())["options"][0]
    theirs_group, theirs_option = uuid4(), uuid4()
    a = m.qr.admin
    a.execute("set session_replication_role = replica")
    a.execute(
        "insert into public.modifier_group (id, tenant_id, name) values (%s, %s, 'Ajeno')",
        (theirs_group, g.tenant2),
    )
    a.execute(
        "insert into public.modifier_option (id, tenant_id, group_id, name)"
        " values (%s, %s, %s, 'Ajena')",
        (theirs_option, g.tenant2, theirs_group),
    )
    a.execute("set session_replication_role = origin")
    try:
        for stolen in (other["id"], str(theirs_option)):
            options = [{**made["options"][0]}, {"id": stolen, "name": "Robada"}]
            r = m.call("PATCH", url, OWNER, json={"options": options})
            assert error(r) == (422, "validation_error", ["options"]), stolen
        names = a.execute(
            "select id, name, group_id from public.modifier_option where id = any(%s)",
            ([UUID(other["id"]), theirs_option],),
        ).fetchall()
        assert {(r[1], r[2]) for r in names} == {
            (other["name"], g.made[1]),
            ("Ajena", theirs_group),
        }
    finally:
        a.execute("set session_replication_role = replica")
        a.execute("delete from public.modifier_option where id = %s", (theirs_option,))
        a.execute("delete from public.modifier_group where id = %s", (theirs_group,))
        a.execute("set session_replication_role = origin")
    only_one = m.call("PATCH", url, OWNER, json={"options": [made["options"][0]]})
    assert error(only_one) == (422, "validation_error", ["max_select"]), "max 2 but one active"
    assert g.audits(UUID(made["id"]))[-1][0] == "modifier_group.created"


def test_archiving_a_group_in_use_is_409_and_nothing_changes(g: Groups) -> None:
    m = g.m
    made = g.made_ok(g.body())
    group = made["id"]
    item = m.qr.api.post(
        "/v1/menu/items",
        json={
            "name": f"Taco {g.run}",
            "category_id": str(m.category),
            "price": 3000,
            "modifier_group_ids": [group],
        },
        headers=m.qr.bearer(OWNER),
    )
    assert item.status_code == 201, item.text
    m.made.append(UUID(item.json()["id"]))
    for method, kw in (("DELETE", {}), ("PATCH", {"json": {"is_active": False}})):
        refused = m.call(method, f"{URL}/{group}", OWNER, **kw)
        assert error(refused)[:2] == (409, "conflict")
        assert refused.json()["error"]["message_es"]
    assert m.call("GET", f"{URL}/{group}", OWNER).json()["is_active"] is True
    assert m.call("DELETE", f"/v1/menu/items/{item.json()['id']}", OWNER).status_code == 204
    assert m.call("DELETE", f"{URL}/{group}", OWNER).status_code == 204
    assert m.call("DELETE", f"{URL}/{group}", OWNER).status_code == 204, "again: no change"
    assert [a[0] for a in g.audits(UUID(group))] == [
        "modifier_group.created",
        "modifier_group.archived",
    ]
    assert not g.held(UUID(group)), "gone from the snapshot"
    assert m.call("GET", f"{URL}/{group}?include_inactive=true", OWNER).json()["is_active"] is False


def test_a_manager_of_one_location_reads_but_does_not_write_and_another_tenant_is_404(
    g: Groups,
) -> None:
    m = g.m
    made = g.made_ok(g.body())
    group = made["id"]
    assert error(g.create(MANAGER, g.body()))[:2] == (403, "forbidden")
    assert error(m.call("PATCH", f"{URL}/{group}", MANAGER, json={"name": "X"}))[:2] == (
        403,
        "forbidden",
    )
    assert error(m.call("DELETE", f"{URL}/{group}", MANAGER))[:2] == (403, "forbidden")
    assert m.call("GET", f"{URL}/{group}", MANAGER).status_code == 200
    other = uuid4()
    for method, body in (("GET", None), ("PATCH", {"name": "X"}), ("DELETE", None)):
        kw = {"json": body} if body else {}
        assert error(m.call(method, f"{URL}/{other}", OWNER, **kw))[:2] == (404, "not_found"), (
            method
        )
