"""#463: a small menu for the real menu item routes' tests, made in the seed's restaurant and
removed after: "Pescado del día", which every location sells (Centro at $380, Polanco at $400),
Centro's own "Especial Centro" ($150), a station at each location and an extras group."""

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from uuid import UUID, uuid4

from pairing_rig import CENTRO, POLANCO, TENANT, Pairing, pairing

FISH_CENTRO, FISH_POLANCO, SPECIAL = 38000, 40000, 15000


class Menu:
    def __init__(self, qr: Pairing) -> None:
        self.qr = qr
        self.fish, self.special = uuid4(), uuid4()
        self.grill, self.bar_polanco, self.extras = uuid4(), uuid4(), uuid4()
        self.made: list[UUID] = []
        """Items the tests create through the API."""
        self.category = qr.one(
            "select id from public.menu_category where tenant_id = %s and is_active"
            " and location_id is null order by id limit 1",
            (TENANT,),
        )
        a = qr.admin
        a.execute("set session_replication_role = replica")
        for item, location, name in (
            (self.fish, None, "Pescado del día"),
            (self.special, CENTRO, "Especial Centro"),
        ):
            a.execute(
                """insert into public.menu_item
                     (id, tenant_id, location_id, name, category_id, kind)
                   values (%s, %s, %s, %s, %s, 'dish')""",
                (item, TENANT, location, name, self.category),
            )
        for item, location, price in (
            (self.fish, CENTRO, FISH_CENTRO),
            (self.fish, POLANCO, FISH_POLANCO),
            (self.special, CENTRO, SPECIAL),
        ):
            a.execute(
                """insert into public.menu_item_price
                     (tenant_id, location_id, menu_item_id, price_gross, effective_from)
                   values (%s, %s, %s, %s, '2026-01-01')""",
                (TENANT, location, item, price),
            )
        a.execute(
            """insert into public.prep_station (id, tenant_id, location_id, name, kind)
               values (%s, %s, %s, 'Parrilla', 'kitchen'), (%s, %s, %s, 'Barra', 'bar')""",
            (self.grill, TENANT, CENTRO, self.bar_polanco, TENANT, POLANCO),
        )
        a.execute(
            "insert into public.modifier_group (id, tenant_id, name) values (%s, %s, 'Extras')",
            (self.extras, TENANT),
        )
        self.polanco_category = uuid4()
        a.execute(
            """insert into public.menu_category (id, tenant_id, location_id, name)
               values (%s, %s, %s, 'Solo Polanco')""",
            (self.polanco_category, TENANT, POLANCO),
        )
        a.execute("set session_replication_role = origin")

    def items(self) -> list[UUID]:
        return [self.fish, self.special, *self.made]

    def call(self, method: str, url: str, user: UUID, **kw: Any) -> Any:
        return self.qr.api.request(method, url, headers={**self.qr.bearer(user)}, **kw)

    def patch(self, user: UUID, item: UUID, body: dict[str, Any]) -> Any:
        return self.call("PATCH", f"/v1/menu/items/{item}", user, json=body)

    def audits(self, item: UUID, action: str = "menu_item.updated") -> list[tuple[Any, ...]]:
        return self.qr.admin.execute(
            """select actor_user_id, before, after from public.audit_log
               where tenant_id = %s and entity_id = %s and action = %s order by ts, id""",
            (TENANT, item, action),
        ).fetchall()

    def prices(self, item: UUID, location: UUID) -> list[tuple[Any, ...]]:
        """(price, tax rate, starts today, ends yesterday) of each price row, oldest first.

        "Today" is the menu business day, the day every menu write dates its rows with
        (`app.menu_business_day`: yesterday until the location's cutoff), never the calendar day."""
        return self.qr.admin.execute(
            """select p.price_gross, p.tax_rate,
                      p.effective_from = d.day,
                      coalesce(p.effective_to = d.day - 1, false)
               from public.menu_item_price p
               cross join lateral (
                 select app.menu_business_day(p.tenant_id, p.location_id) as day) d
               where p.menu_item_id = %s and p.location_id = %s order by p.effective_from, p.id""",
            (item, location),
        ).fetchall()

    def pulled(self, item: UUID, location: UUID = CENTRO) -> int:
        return int(
            self.qr.one(
                """select count(*) from public.sync_change
                   where tenant_id = %s and location_id = %s and entity_id = %s""",
                (TENANT, location, item),
            )
        )

    def cleanup(self) -> None:
        items = self.items()
        a = self.qr.admin
        a.execute("set session_replication_role = replica")
        a.execute(
            "delete from public.audit_log where tenant_id = %s and entity_id = any(%s)",
            (TENANT, items),
        )
        a.execute(
            "delete from public.sync_change where tenant_id = %s and entity_id = any(%s)",
            (TENANT, [*items, self.grill, self.bar_polanco, self.extras]),
        )
        for table in (
            "menu_item_price",
            "menu_item_location",
            "menu_item_modifier_group",
            "menu_item_min_weight_change",  # #501: written by the trigger on a real update
        ):
            a.execute(f"delete from public.{table} where menu_item_id = any(%s)", (items,))
        a.execute("delete from public.menu_item where id = any(%s)", (items,))
        a.execute(
            "delete from public.prep_station where id = any(%s)", ([self.grill, self.bar_polanco],)
        )
        a.execute("delete from public.modifier_group where id = %s", (self.extras,))
        a.execute("delete from public.menu_category where id = %s", (self.polanco_category,))
        a.execute("set session_replication_role = origin")


@contextmanager
def menu_rig(db_url: str) -> Iterator[Menu]:
    with pairing(db_url) as qr:
        made = Menu(qr)
        try:
            yield made
        finally:
            made.cleanup()


def error(answer: Any) -> tuple[Any, ...]:
    body = answer.json()["error"]
    return answer.status_code, body["code"], [d["field"] for d in body["details"]]
