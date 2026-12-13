"""#462: the back office marks a menu item open price on the real API (`PATCH /v1/menu/items/{id}`,
contract v0.18), against the database.

Rodrigo, the owner, marks the fish of the day "precio abierto": `200` with the item as Centro's
devices see it (its price there, the mark on, the version up), one audit row `menu_item.marked`,
and the change reaches the devices' next pull. The same value again writes nothing. An old version
answers `409`. Lupita, manager of Centro only, marks Centro's own special but not an item every
location sells (`403`); a cashier never (`403`); another field than the marks is `422` and changes
nothing; an unknown item is `404`.
"""

import logging
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from pairing_rig import CENTRO, MANAGER, OWNER, POLANCO, TENANT, Pairing, pairing

from mermia_api.v1 import menu
from tamal_contracts.catalog import MenuItem

pytestmark = pytest.mark.db

FISH_PRICE = 38000


class Menu:
    """Two items made for the test, priced at Centro: one every location sells, one Centro's."""

    def __init__(self, qr: Pairing) -> None:
        self.qr = qr
        self.fish, self.special = uuid4(), uuid4()
        category = qr.one(
            "select id from public.menu_category where tenant_id = %s order by id limit 1",
            (TENANT,),
        )
        qr.admin.execute("set session_replication_role = replica")
        for item, location, name in (
            (self.fish, None, "Pescado del día"),
            (self.special, CENTRO, "Especial Centro"),
        ):
            qr.admin.execute(
                """insert into public.menu_item
                     (id, tenant_id, location_id, name, category_id, kind)
                   values (%s, %s, %s, %s, %s, 'dish')""",
                (item, TENANT, location, name, category),
            )
            qr.admin.execute(
                """insert into public.menu_item_price
                     (tenant_id, location_id, menu_item_id, price_gross, effective_from)
                   values (%s, %s, %s, %s, '2026-01-01')""",
                (TENANT, CENTRO, item, FISH_PRICE),
            )
        qr.admin.execute("set session_replication_role = origin")

    def patch(self, user: UUID, item: UUID, body: dict[str, Any]) -> Any:
        return self.qr.api.patch(f"/v1/menu/items/{item}", json=body, headers=self.qr.bearer(user))

    def is_open(self, item: UUID) -> bool:
        return bool(self.qr.one("select open_price from public.menu_item where id = %s", (item,)))

    def audits(self, item: UUID) -> list[tuple[Any, ...]]:
        return self.qr.admin.execute(
            """select actor_user_id, before, after from public.audit_log
               where tenant_id = %s and entity_id = %s and action = 'menu_item.marked'
               order by ts""",
            (TENANT, item),
        ).fetchall()

    def pulled(self, item: UUID) -> int:
        return int(
            self.qr.one(
                """select count(*) from public.sync_change
                   where tenant_id = %s and location_id = %s and entity_id = %s""",
                (TENANT, CENTRO, item),
            )
        )

    def cleanup(self) -> None:
        items = [self.fish, self.special]
        self.qr.admin.execute("set session_replication_role = replica")
        self.qr.admin.execute(
            "delete from public.audit_log where tenant_id = %s and entity_id = any(%s)",
            (TENANT, items),
        )
        self.qr.admin.execute(
            "delete from public.sync_change where tenant_id = %s and entity_id = any(%s)",
            (TENANT, items),
        )
        for table in ("menu_item_price", "menu_item_min_weight_change"):
            self.qr.admin.execute(
                f"delete from public.{table} where menu_item_id = any(%s)", (items,)
            )
        self.qr.admin.execute("delete from public.menu_item where id = any(%s)", (items,))
        self.qr.admin.execute("set session_replication_role = origin")


@pytest.fixture
def m(db_url: str) -> Iterator[Menu]:
    with pairing(db_url) as qr:
        made = Menu(qr)
        try:
            yield made
        finally:
            made.cleanup()


def marks(open_price: bool, sold_by_weight: bool) -> dict[str, bool]:
    return {"open_price": open_price, "sold_by_weight": sold_by_weight}


def error(answer: Any) -> tuple[int, str, str]:
    body = answer.json()["error"]
    return answer.status_code, body["code"], body["message_es"]


def test_the_owner_marks_the_fish_open_price(m: Menu) -> None:
    before = m.pulled(m.fish)
    answer = m.patch(OWNER, m.fish, {"open_price": True})
    assert answer.status_code == 200, answer.text
    item = MenuItem.model_validate(answer.json())
    assert (item.id, item.open_price, item.price, item.version) == (m.fish, True, FISH_PRICE, 2)
    assert m.is_open(m.fish)
    assert m.audits(m.fish) == [(OWNER, marks(False, False), marks(True, False))]
    request = m.qr.one(  # #470: the database writes the row, with the request's id
        "select request_id from public.audit_log where entity_id = %s and action = %s",
        (m.fish, "menu_item.marked"),
    )
    assert isinstance(request, str) and request
    assert m.pulled(m.fish) > before  # Centro's devices get it in their next pull


def test_the_same_value_again_writes_nothing(m: Menu) -> None:
    assert m.patch(OWNER, m.fish, {"open_price": True}).status_code == 200
    again = m.patch(OWNER, m.fish, {"open_price": True, "version": 2})
    assert again.status_code == 200, again.text
    assert again.json()["version"] == 2
    assert len(m.audits(m.fish)) == 1


def test_an_old_version_changes_nothing(m: Menu) -> None:
    assert m.patch(OWNER, m.fish, {"open_price": True}).status_code == 200
    stale = m.patch(OWNER, m.fish, {"open_price": False, "version": 1})
    assert error(stale) == (409, "version_conflict", menu.CHANGED_ES)
    assert m.is_open(m.fish)
    assert m.patch(OWNER, m.fish, {"open_price": False, "version": 2}).status_code == 200
    assert not m.is_open(m.fish)


def test_a_manager_marks_their_locations_arrachera_sold_by_weight(m: Menu) -> None:
    """Centro's "Arrachera por kilo": its price is per kilo from now on, any quantity goes."""
    answer = m.patch(MANAGER, m.special, {"sold_by_weight": True})
    assert answer.status_code == 200, answer.text
    item = MenuItem.model_validate(answer.json())
    assert (item.sold_by_weight, item.open_price, item.price) == (True, False, FISH_PRICE)
    assert m.audits(m.special) == [(MANAGER, marks(False, False), marks(False, True))]
    refused = m.patch(MANAGER, m.fish, {"sold_by_weight": True})
    assert error(refused) == (403, "forbidden", "No tienes permiso para hacer esto.")
    assert m.audits(m.fish) == []


def test_a_manager_marks_their_locations_item_but_not_one_every_location_sells(m: Menu) -> None:
    answer = m.patch(MANAGER, m.special, {"open_price": True})
    assert answer.status_code == 200, answer.text
    assert m.audits(m.special) == [(MANAGER, marks(False, False), marks(True, False))]
    refused = m.patch(MANAGER, m.fish, {"open_price": True})
    assert error(refused) == (403, "forbidden", "No tienes permiso para hacer esto.")
    assert not m.is_open(m.fish) and m.audits(m.fish) == []


def test_a_cashier_never_marks(m: Menu) -> None:
    cashier = m.qr.cashier()
    assert error(m.patch(cashier, m.fish, {"open_price": True}))[:2] == (403, "forbidden")
    assert not m.is_open(m.fish)


def test_a_mark_with_another_field_is_one_update(m: Menu) -> None:
    """#463: since the rest of the route, a mark set with another field is one change of the item,
    audited as `menu_item.updated` (only a body of marks alone is `menu_item.marked`)."""
    answer = m.patch(OWNER, m.fish, {"open_price": True, "name": "Pescado zarandeado"})
    assert answer.status_code == 200, answer.text
    assert (answer.json()["name"], answer.json()["open_price"]) == ("Pescado zarandeado", True)
    assert m.audits(m.fish) == []
    updated = m.qr.admin.execute(
        "select before, after from public.audit_log where entity_id = %s and action = %s",
        (m.fish, "menu_item.updated"),
    ).fetchall()
    assert updated == [
        (
            {"name": "Pescado del día", "open_price": False},
            {"name": "Pescado zarandeado", "open_price": True},
        )
    ]


def test_a_null_mark_is_refused_and_changes_nothing(m: Menu) -> None:
    answer = m.patch(OWNER, m.fish, {"open_price": None})
    assert error(answer) == (422, "validation_error", menu.CHECK_ES)
    assert not m.is_open(m.fish) and m.audits(m.fish) == []


def test_an_unknown_item_or_location_is_not_found(m: Menu) -> None:
    assert error(m.patch(OWNER, uuid4(), {"open_price": True}))[:2] == (404, "not_found")
    elsewhere = m.patch(OWNER, m.fish, {"open_price": True, "location_id": str(uuid4())})
    assert error(elsewhere)[:2] == (404, "not_found")
    assert elsewhere.json()["error"]["message"] == "menu item not found"
    assert not m.is_open(m.fish) and m.audits(m.fish) == []  # the change rolled back


def test_a_mark_with_another_location_than_the_items_own_is_422(m: Menu) -> None:
    """#488: Centro's own special marked "for Polanco" is the `422 location_id` every other
    body gets, not a `404` from the read after the write; nothing is written."""
    answer = m.patch(OWNER, m.special, {"open_price": True, "location_id": str(POLANCO)})
    assert error(answer)[:2] == (422, "validation_error")
    assert [d["field"] for d in answer.json()["error"]["details"]] == ["location_id"]
    assert not m.is_open(m.special) and m.audits(m.special) == []
    # its own location, or an item every location sells at any location, still marks
    assert (
        m.patch(OWNER, m.special, {"open_price": True, "location_id": str(CENTRO)}).status_code
        == 200
    )
    assert (
        m.patch(OWNER, m.fish, {"open_price": True, "location_id": str(POLANCO)}).status_code == 200
    )


def test_a_location_the_caller_cannot_see_is_404_even_for_a_mark(m: Menu) -> None:
    """#488 review: Lupita (Centro only) marks Centro's special "for Polanco": `404`, as every
    other body gets, not a `422` that would tell her the item is Centro's."""
    answer = m.patch(MANAGER, m.special, {"open_price": True, "location_id": str(POLANCO)})
    assert error(answer)[:2] == (404, "not_found")
    assert not m.is_open(m.special) and m.audits(m.special) == []


def test_the_permission_is_checked_before_the_location_asked(m: Menu) -> None:
    """#470: Lupita may not mark the fish every location sells. A location she made up in the
    body changes nothing about that: `403`, not a `404` that names the location."""
    answer = m.patch(MANAGER, m.fish, {"open_price": True, "location_id": str(uuid4())})
    assert error(answer) == (403, "forbidden", "No tienes permiso para hacer esto.")


def test_a_refused_mark_is_logged_as_a_security_event(
    m: Menu, caplog: pytest.LogCaptureFixture
) -> None:
    """#470: ids only, never a name."""
    cashier = m.qr.cashier()
    with caplog.at_level(logging.WARNING, logger=menu.__name__):
        assert m.patch(MANAGER, m.fish, {"open_price": True}).status_code == 403
        assert m.patch(cashier, m.fish, {"open_price": True}).status_code == 403
    refused = [r.getMessage() for r in caplog.records if "menu_item.mark_refused" in r.getMessage()]
    assert len(refused) == 2
    assert f"user={MANAGER}" in refused[0] and f"item={m.fish}" in refused[0]
    assert f"user={cashier}" in refused[1] and "role=cashier" in refused[1]
    assert all("Lupita" not in line for line in refused)
