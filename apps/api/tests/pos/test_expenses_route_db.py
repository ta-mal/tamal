"""TM-193: expense categories, expenses and the cash drawer's expenses, against the database.

Everything runs in tenants of the tests' own (`Account`, removed whole), never the seed's.

- A cash_out of a drawer is an expense: the movement's location, cash, its business day (the
  cutoff of the moment it happened), its category, or "Sin categoría" when it has none, a bad
  one or another tenant's. A withdrawal and a cash_in make nothing. A correction is the signed
  effect on the DRAWER (03-api-contract rule 14: expected cash = ... - cash out - withdrawals +
  corrections), so +300 on a 1000 cash out leaves a 700 expense, and one that reaches 0 deletes it.
- The movement is stored whatever happens to its expense.
- An expense from the drawer changes only its category and description; deleting it is 409.
- A waiter, a manager and a PIN session get 403 on every finance route; another tenant 404;
  an old version 409; an Idempotency-Key replays.
"""

# ruff: noqa: E501

import datetime as dt
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from conformance_rig import Account
from fastapi.testclient import TestClient
from pin_session_rig import Pins, pin_rig
from push_rig import Rig
from route_rig import auth
from v1_rig import VERIFIER, token

from mermia_api.main import app
from mermia_api.v1.session import token_verifier

pytestmark = pytest.mark.db

CATS, EXPS = "/v1/finance/expense-categories", "/v1/finance/expenses"
Conn = psycopg.Connection[Any]
NINE = {
    "Renta",
    "Luz",
    "Agua",
    "Gas",
    "Mantenimiento",
    "Insumos",
    "Limpieza",
    "Otros",
    "Sin categoría",
}


@dataclass
class World:
    api: TestClient
    admin: Conn
    mine: Account
    other: Account
    loc: UUID = field(default_factory=uuid4)
    loc2: UUID = field(default_factory=uuid4)
    extra_users: list[UUID] = field(default_factory=list)

    def as_(self, who: Account | UUID) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {token(who.auth_id if isinstance(who, Account) else who)}"
        }

    def member(self, role: str, *, locations: list[UUID] | None = None) -> UUID:
        """A member of `mine` with a role (and the locations it is limited to): its auth id."""
        user, sub = uuid4(), uuid4()
        self.admin.execute(
            "insert into public.app_user (id, name, auth_user_id) values (%s, %s, %s)",
            (user, f"TM-193 {role}", sub),
        )
        self.admin.execute(
            "insert into public.membership (tenant_id, user_id, role, location_ids, all_locations)"
            " values (%s, %s, %s::app.member_role, %s, %s)",
            (self.mine.tenant, user, role, locations, locations is None),
        )
        self.extra_users.append(user)
        return sub

    def one(self, sql: str, *args: Any) -> Any:
        row = self.admin.execute(sql, args).fetchone()
        return None if row is None else row[0]

    def cat(self, name: str) -> UUID:
        got: UUID = self.one(
            "select id from public.expense_category where tenant_id = %s and name = %s",
            self.mine.tenant, name,
        )  # fmt: skip
        return got

    def cash(self, kind: str, amount: int, *, category: Any = None, corrects: UUID | None = None,
             note: str | None = None, at: str = "2026-12-10T15:00:00Z", loc: UUID | None = None,
             by: UUID | None = None) -> UUID:  # fmt: skip
        """A movement as a push stores it (as the owner of the tables; the trigger is the system's)."""
        mid = uuid4()
        self.admin.execute(
            """insert into public.pos_cash_movement
                 (id, tenant_id, location_id, shift_id, kind, amount, reason_code, note,
                  expense_category_id, corrects_id, created_at_device, created_by, device_id, change_seq)
               values (%s, %s, %s, %s, %s::app.cash_movement_kind, %s, 'otro', %s, %s, %s, %s, %s, %s, 0)""",
            (mid, self.mine.tenant, loc or self.loc, uuid4(), kind, amount, note, category, corrects,
             at, by or uuid4(), uuid4()),
        )  # fmt: skip
        return mid

    def expense_of(self, movement: UUID) -> tuple[Any, ...] | None:
        return self.admin.execute(
            """select id, location_id, category_id, amount, business_date, payment_method::text,
                      description, created_by from public.expense where cash_movement_id = %s""",
            (movement,),
        ).fetchone()

    def audits(self, entity: UUID) -> list[str]:
        return [
            r[0]
            for r in self.admin.execute(
                "select action from public.audit_log where entity_id = %s order by ts, id",
                (entity,),
            ).fetchall()
        ]


@pytest.fixture
def w(db_url: str) -> Iterator[World]:
    app.dependency_overrides[token_verifier] = lambda: VERIFIER
    with psycopg.connect(db_url, autocommit=True) as admin, TestClient(app) as api:
        mine, other = Account(admin), Account(admin)
        for a in (mine, other):
            a.create()
            admin.execute("select app.seed_expense_categories(%s)", (a.tenant,))
        world = World(api=api, admin=admin, mine=mine, other=other)
        for loc in (world.loc, world.loc2):
            admin.execute(
                "insert into public.location (id, tenant_id, name, timezone, business_day_cutoff)"
                " values (%s, %s, %s, 'America/Mexico_City', '04:00')",
                (loc, mine.tenant, f"Sucursal {loc}"),
            )
        try:
            yield world
        finally:
            app.dependency_overrides.pop(token_verifier, None)
            mine.remove()
            other.remove()
            admin.execute("delete from public.app_user where id = any(%s)", (world.extra_users,))


def make_expense(w: World, **over: Any) -> Any:
    body = {"location_id": str(w.loc), "category_id": str(w.cat("Renta")), "amount": 5000,
            "payment_method": "transfer", **over}  # fmt: skip
    return w.api.post(EXPS, json=body, headers=w.as_(w.mine))


# The drawer ---------------------------------------------------------------------------------
def test_a_cash_out_is_an_expense_with_its_category_and_the_business_day_of_that_moment(
    w: World,
) -> None:
    staff = uuid4()
    w.admin.execute(
        "insert into public.staff (id, tenant_id, display_name, user_id) values (%s, %s, 'Caja', %s)",
        (staff, w.mine.tenant, w.mine.user),
    )
    # 15:00Z is 09:00 in Mexico City: that day. 08:00Z is 02:00: before the 04:00 cutoff, the day before.
    day = w.cash("cash_out", 25000, category=w.cat("Gas"), note="Tanque", by=staff)
    night = w.cash("cash_out", 100, category=w.cat("Luz"), at="2026-12-10T08:00:00Z")
    e = w.expense_of(day)
    assert e is not None
    assert (e[1], e[2], e[3], e[4], e[5], e[6]) == (
        w.loc, w.cat("Gas"), 25000, dt.date(2026, 12, 10), "cash", "Tanque"
    )  # fmt: skip
    # a drawer expense always holds the staff id the movement carries, even when that person has an account
    assert e[7] == staff
    assert w.expense_of(night)[4] == dt.date(2026, 12, 9)  # type: ignore[index]
    assert w.audits(e[0]) == ["expense.from_cash_out"]
    # the owner reads it, through the API, with the movement's id; one written by the API holds the account
    r = w.api.get(f"{EXPS}/{e[0]}", headers=w.as_(w.mine))
    assert r.status_code == 200, r.text
    assert r.json()["cash_movement_id"] == str(day)
    assert r.json()["created_by"] == str(staff)
    by_hand = make_expense(w).json()
    assert by_hand["created_by"] == str(w.mine.user)


def test_a_cash_out_without_or_with_a_bad_category_lands_in_sin_categoria_and_the_movement_stays(
    w: World,
) -> None:
    sin = w.cat("Sin categoría")
    inactive = w.cat("Otros")
    w.admin.execute(
        "update public.expense_category set is_active = false where id = %s", (inactive,)
    )
    foreign = w.one(
        "select id from public.expense_category where tenant_id = %s limit 1", w.other.tenant
    )
    cases = [
        (w.cash("cash_out", 100), sin),  # none
        (w.cash("cash_out", 100, category=uuid4()), sin),  # an id that is nothing
        (w.cash("cash_out", 100, category=foreign), sin),  # another tenant's
        (
            w.cash("cash_out", 100, category=inactive),
            inactive,
        ),  # an inactive one of the tenant: kept
    ]
    for movement, category in cases:
        assert w.one("select count(*) from public.pos_cash_movement where id = %s", movement) == 1
        assert w.expense_of(movement)[2] == category  # type: ignore[index]


def test_a_cash_out_makes_sin_categoria_when_the_tenant_has_none(w: World) -> None:
    w.admin.execute(
        "delete from public.expense_category where tenant_id = %s and name = 'Sin categoría'",
        (w.mine.tenant,),
    )
    m = w.cash("cash_out", 100)
    assert w.expense_of(m)[2] == w.cat("Sin categoría")  # type: ignore[index]


def test_a_withdrawal_and_a_cash_in_make_no_expense(w: World) -> None:
    for kind in ("withdrawal", "cash_in"):
        m = w.cash(kind, 5000, category=w.cat("Renta"))
        assert w.expense_of(m) is None
    assert w.one("select count(*) from public.expense where tenant_id = %s", w.mine.tenant) == 0


def test_a_failing_expense_never_fails_the_movement(w: World) -> None:
    """A second cash_out with the same movement id cannot be (the table's key refuses it), so break
    the trigger's own insert instead: a location row that the expense's foreign key refuses."""
    w.admin.execute("alter table public.expense add constraint zz_never check (amount <> 4242)")
    try:
        m = w.cash("cash_out", 4242, category=w.cat("Gas"))
    finally:
        w.admin.execute("alter table public.expense drop constraint zz_never")
    assert w.one("select count(*) from public.pos_cash_movement where id = %s", m) == 1
    assert w.expense_of(m) is None  # skipped with a WARNING


def test_a_correction_adjusts_the_expense_and_one_that_zeroes_it_deletes_it(w: World) -> None:
    out = w.cash("cash_out", 1000, category=w.cat("Gas"))
    eid = w.expense_of(out)[0]  # type: ignore[index]
    # +300 on the drawer: 300 less was spent
    w.cash("correction", 300, corrects=out)
    assert w.expense_of(out)[3] == 700  # type: ignore[index]
    # a correction of a correction counts against the same expense; -100 on the drawer: 100 more
    first = w.cash("correction", -100, corrects=out)
    w.cash("correction", 50, corrects=first)
    assert w.expense_of(out)[3] == 700 + 100 - 50  # type: ignore[index]
    w.cash("correction", 750, corrects=out)  # exactly what is left
    assert w.expense_of(out) is None
    assert w.one("select count(*) from public.pos_cash_movement where corrects_id = %s", out) == 3
    assert w.audits(eid) == [
        "expense.from_cash_out", "expense.corrected", "expense.corrected", "expense.corrected",
        "expense.deleted_by_correction",
    ]  # fmt: skip
    # a correction of an expense already gone, or of a withdrawal, is stored and changes nothing
    w.cash("correction", 10, corrects=out)
    w.cash("correction", 10, corrects=w.cash("withdrawal", 10))


def test_a_correction_that_overshoots_deletes_the_expense(w: World) -> None:
    out = w.cash("cash_out", 500)
    w.cash("correction", 900, corrects=out)
    assert w.expense_of(out) is None


def test_a_correction_that_arrives_before_its_cash_out_is_counted_when_the_cash_out_comes(
    w: World,
) -> None:
    out = uuid4()
    w.cash("correction", 315000, corrects=out)  # the push may deliver it first
    assert w.one("select count(*) from public.expense where tenant_id = %s", w.mine.tenant) == 0
    w.admin.execute(
        """insert into public.pos_cash_movement (id, tenant_id, location_id, shift_id, kind, amount, reason_code,
             created_at_device, created_by, device_id, change_seq)
           values (%s, %s, %s, %s, 'cash_out', 350000, 'otro', now(), %s, %s, 0)""",
        (out, w.mine.tenant, w.loc, uuid4(), uuid4(), uuid4()),
    )
    assert w.expense_of(out)[3] == 35000  # type: ignore[index]


def test_a_correction_that_arrives_before_its_own_parent_correction_is_counted_too(
    w: World,
) -> None:
    out, first = uuid4(), uuid4()
    w.admin.execute(
        """insert into public.pos_cash_movement (id, tenant_id, location_id, shift_id, kind, amount, reason_code,
             created_at_device, created_by, device_id, change_seq)
           values (%s, %s, %s, %s, 'cash_out', 1000, 'otro', now(), %s, %s, 0)""",
        (out, w.mine.tenant, w.loc, uuid4(), uuid4(), uuid4()),
    )
    w.cash("correction", 100, corrects=first)  # its parent is not here yet
    assert w.expense_of(out)[3] == 1000  # type: ignore[index]
    w.admin.execute(
        """insert into public.pos_cash_movement (id, tenant_id, location_id, shift_id, kind, amount, reason_code,
             corrects_id, created_at_device, created_by, device_id, change_seq)
           values (%s, %s, %s, %s, 'correction', 300, 'otro', %s, now(), %s, %s, 0)""",
        (first, w.mine.tenant, w.loc, uuid4(), out, uuid4(), uuid4()),
    )
    assert w.expense_of(out)[3] == 600  # type: ignore[index]  # 1000 - 300 - 100


def test_correcting_to_zero_and_then_undoing_brings_the_expense_back_with_its_category(
    w: World,
) -> None:
    out = w.cash("cash_out", 1000, category=w.cat("Gas"), note="Tanque")
    w.cash("correction", 1000, corrects=out)
    assert w.expense_of(out) is None
    w.cash("correction", -400, corrects=out)  # 400 more left the drawer than the zeroing said
    e = w.expense_of(out)
    assert e is not None
    assert (e[2], e[3], e[6], e[7] is not None) == (w.cat("Gas"), 400, "Tanque", True)
    w.cash("correction", -600, corrects=out)  # all of it again
    assert w.expense_of(out)[3] == 1000  # type: ignore[index]
    assert w.audits(e[0]) == [
        "expense.from_cash_out",
        "expense.corrected",
    ]  # made again, then corrected


def test_a_chain_of_corrections_longer_than_the_limit_still_stores_every_movement(w: World) -> None:
    out = w.cash("cash_out", 100000)
    last = out
    for _ in range(52):
        last = w.cash("correction", 1, corrects=last)
    assert (
        w.one("select count(*) from public.pos_cash_movement where tenant_id = %s", w.mine.tenant)
        == 53
    )
    assert w.expense_of(out) is not None


def test_an_expense_from_the_drawer_changes_only_category_and_description(w: World) -> None:
    out = w.cash("cash_out", 1000, category=w.cat("Gas"))
    e = w.expense_of(out)
    assert e is not None
    url, h = f"{EXPS}/{e[0]}", w.as_(w.mine)
    for body in ({"amount": 2000}, {"business_date": "2026-12-01"}, {"payment_method": "card"},
                 {"supplier_id": str(uuid4())}):  # fmt: skip
        r = w.api.patch(url, json=body, headers=h)
        assert (r.status_code, r.json()["error"]["code"]) == (409, "conflict"), (body, r.text)
    assert w.api.delete(url, headers=h).status_code == 409
    # the same amount is no change; category and description are
    same = w.api.patch(url, json={"amount": 1000}, headers=h)
    assert same.status_code == 200 and same.json()["version"] == 1
    r = w.api.patch(
        url, json={"category_id": str(w.cat("Insumos")), "description": "Gas LP"}, headers=h
    )
    assert r.status_code == 200, r.text
    assert (r.json()["category_id"], r.json()["description"], r.json()["amount"]) == (
        str(w.cat("Insumos")), "Gas LP", 1000
    )  # fmt: skip
    assert w.one("select count(*) from public.expense where id = %s", e[0]) == 1


# Categories ---------------------------------------------------------------------------------
def test_the_nine_default_categories(w: World) -> None:
    got = w.api.get(CATS, headers=w.as_(w.mine))
    assert got.status_code == 200, got.text
    assert {c["name"] for c in got.json()["items"]} == NINE
    kinds = {c["name"]: c["kind"] for c in got.json()["items"]}
    assert [n for n, k in kinds.items() if k == "fixed"] and {n for n, k in kinds.items() if k == "fixed"} == {
        "Renta", "Luz", "Agua", "Gas"
    }  # fmt: skip
    # seeding again changes nothing
    w.admin.execute("select app.seed_expense_categories(%s)", (w.mine.tenant,))
    assert (
        w.one("select count(*) from public.expense_category where tenant_id = %s", w.mine.tenant)
        == 9
    )


def test_a_category_is_created_renamed_deactivated_and_deleted(w: World) -> None:
    h = w.as_(w.mine)
    long = w.api.post(CATS, json={"name": "x" * 120}, headers=h)  # the contract's Name: up to 120
    assert long.status_code == 201, long.text
    made = w.api.post(CATS, json={"name": "Publicidad", "kind": "fixed"}, headers=h)
    assert made.status_code == 201, made.text
    cat = made.json()
    assert (cat["name"], cat["kind"], cat["is_active"], cat["version"]) == (
        "Publicidad",
        "fixed",
        True,
        1,
    )
    dup = w.api.post(CATS, json={"name": "Publicidad"}, headers=h)
    assert (dup.status_code, dup.json()["error"]["code"]) == (409, "conflict")
    upd = w.api.patch(f"{CATS}/{cat['id']}", json={"name": "Marketing", "version": 1}, headers=h)
    assert upd.status_code == 200 and (upd.json()["name"], upd.json()["version"]) == (
        "Marketing",
        2,
    )
    stale = w.api.patch(f"{CATS}/{cat['id']}", json={"name": "Otra", "version": 1}, headers=h)
    assert (stale.status_code, stale.json()["error"]["code"]) == (409, "version_conflict")
    off = w.api.patch(f"{CATS}/{cat['id']}", json={"is_active": False}, headers=h)
    assert off.json()["is_active"] is False
    ids = [c["id"] for c in w.api.get(CATS, headers=h).json()["items"]]
    assert cat["id"] not in ids
    ids = [
        c["id"]
        for c in w.api.get(CATS, params={"include_inactive": True}, headers=h).json()["items"]
    ]
    assert cat["id"] in ids
    assert w.api.delete(f"{CATS}/{cat['id']}", headers=h).status_code == 204
    assert w.api.get(f"{CATS}/{cat['id']}", headers=h).status_code == 404
    assert w.audits(UUID(cat["id"])) == [
        "expense_category.created", "expense_category.updated", "expense_category.updated",
        "expense_category.deleted",
    ]  # fmt: skip


def test_deleting_a_category_with_expenses_is_409_and_says_to_deactivate_it(w: World) -> None:
    h = w.as_(w.mine)
    assert make_expense(w).status_code == 201
    r = w.api.delete(f"{CATS}/{w.cat('Renta')}", headers=h)
    assert (r.status_code, r.json()["error"]["code"]) == (409, "conflict")
    assert "Desactívala" in r.json()["error"]["message_es"]
    assert w.one("select count(*) from public.expense_category where id = %s", w.cat("Renta")) == 1
    # one a cash out used counts too
    w.cash("cash_out", 100, category=w.cat("Luz"))
    assert w.api.delete(f"{CATS}/{w.cat('Luz')}", headers=h).status_code == 409
    # and a recurring expense
    w.admin.execute(
        """insert into public.recurring_expense (tenant_id, location_id, category_id, name, amount, period, starts_on)
           values (%s, %s, %s, 'Renta mensual', 1000, 'monthly', '2026-12-01')""",
        (w.mine.tenant, w.loc, w.cat("Agua")),
    )
    assert w.api.delete(f"{CATS}/{w.cat('Agua')}", headers=h).status_code == 409


# Expenses -----------------------------------------------------------------------------------
def test_an_expense_is_created_read_changed_and_deleted_and_each_change_is_audited(
    w: World,
) -> None:
    h = w.as_(w.mine)
    made = make_expense(w, description="Renta de diciembre", business_date="2026-12-01")
    assert made.status_code == 201, made.text
    e = made.json()
    assert (e["amount"], e["business_date"], e["payment_method"], e["cash_movement_id"], e["version"]) == (
        5000, "2026-12-01", "transfer", None, 1
    )  # fmt: skip
    assert e["created_by"] == str(w.mine.user) and e["location_id"] == str(w.loc)
    assert w.api.get(f"{EXPS}/{e['id']}", headers=h).json() == e
    assert e["id"] in [x["id"] for x in w.api.get(EXPS, headers=h).json()["items"]]
    upd = w.api.patch(
        f"{EXPS}/{e['id']}", json={"amount": 6000, "description": None, "version": 1}, headers=h
    )
    assert upd.status_code == 200, upd.text
    assert (upd.json()["amount"], upd.json()["description"], upd.json()["version"]) == (
        6000,
        None,
        2,
    )
    stale = w.api.patch(f"{EXPS}/{e['id']}", json={"amount": 7000, "version": 1}, headers=h)
    assert (stale.status_code, stale.json()["error"]["code"]) == (409, "version_conflict")
    assert w.api.delete(f"{EXPS}/{e['id']}", headers=h).status_code == 204
    assert w.api.get(f"{EXPS}/{e['id']}", headers=h).status_code == 404
    assert w.audits(UUID(e["id"])) == ["expense.created", "expense.updated", "expense.deleted"]


def test_an_expense_without_a_date_gets_the_business_day_at_the_location(w: World) -> None:
    q = "select app.menu_business_day(%s, %s)"
    before = w.one(q, w.mine.tenant, w.loc)
    r = make_expense(w)
    after_ = w.one(q, w.mine.tenant, w.loc)
    assert r.status_code == 201, r.text
    assert dt.date.fromisoformat(r.json()["business_date"]) in (before, after_)


def test_the_checks_the_database_makes_are_422_and_write_nothing(w: World) -> None:
    n = "select count(*) from public.expense where tenant_id = %s"
    off = w.cat("Gas")
    w.admin.execute("update public.expense_category set is_active = false where id = %s", (off,))
    for over in ({"category_id": str(uuid4())}, {"category_id": str(off)}, {"supplier_id": str(uuid4())},
                 {"receipt_file_id": str(uuid4())}):  # fmt: skip
        r = make_expense(w, **over)
        assert r.status_code == 422, (over, r.text)
    assert w.api.post(CATS, json={"name": "   "}, headers=w.as_(w.mine)).status_code == 422
    assert w.one(n, w.mine.tenant) == 0


def test_the_idempotency_key_replays_the_first_answer_and_writes_once(w: World) -> None:
    h = {**w.as_(w.mine), "Idempotency-Key": "tm193-key"}
    body = {
        "location_id": str(w.loc),
        "category_id": str(w.cat("Luz")),
        "amount": 900,
        "payment_method": "cash",
    }
    first = w.api.post(EXPS, json=body, headers=h)
    again = w.api.post(EXPS, json=body, headers=h)
    assert (first.status_code, again.status_code) == (201, 201)
    assert first.json() == again.json()
    assert w.one("select count(*) from public.expense where tenant_id = %s", w.mine.tenant) == 1
    other = w.api.post(EXPS, json={**body, "amount": 901}, headers=h)
    assert (other.status_code, other.json()["error"]["code"]) == (409, "idempotency_conflict")
    k = {**w.as_(w.mine), "Idempotency-Key": "tm193-cat"}
    c1 = w.api.post(CATS, json={"name": "Seguros"}, headers=k)
    c2 = w.api.post(CATS, json={"name": "Seguros"}, headers=k)
    assert (c1.status_code, c2.status_code, c1.json() == c2.json()) == (201, 201, True)


def test_another_tenant_sees_nothing_and_changes_nothing(w: World) -> None:
    e = make_expense(w).json()
    cat = w.cat("Renta")
    theirs = w.as_(w.other)
    for method, url, kw in (
        ("GET", f"{EXPS}/{e['id']}", {}),
        ("PATCH", f"{EXPS}/{e['id']}", {"json": {"amount": 1}}),
        ("DELETE", f"{EXPS}/{e['id']}", {}),
        ("GET", f"{CATS}/{cat}", {}),
        ("PATCH", f"{CATS}/{cat}", {"json": {"name": "Mía"}}),
        ("DELETE", f"{CATS}/{cat}", {}),
    ):
        r = w.api.request(method, url, headers=theirs, **kw)
        assert (r.status_code, r.json()["error"]["code"]) == (404, "not_found"), (
            method,
            url,
            r.text,
        )
    # their lists hold only theirs; a location and a category of mine are not theirs to use
    assert e["id"] not in [x["id"] for x in w.api.get(EXPS, headers=theirs).json()["items"]]
    assert cat not in [x["id"] for x in w.api.get(CATS, headers=theirs).json()["items"]]
    mine_ids = {"location_id": str(w.loc), "category_id": str(cat)}
    r = w.api.post(EXPS, json={**mine_ids, "amount": 1, "payment_method": "cash"}, headers=theirs)
    assert r.status_code == 404
    assert w.one("select name from public.expense_category where id = %s", cat) == "Renta"
    assert w.one("select amount from public.expense where id = %s", e["id"]) == 5000


def test_a_member_limited_to_one_location_reaches_only_its_expenses(w: World) -> None:
    sub = w.member("admin", locations=[w.loc])
    mine, elsewhere = make_expense(w).json(), make_expense(w, location_id=str(w.loc2)).json()
    h = w.as_(sub)
    ids = [x["id"] for x in w.api.get(EXPS, headers=h).json()["items"]]
    assert ids == [mine["id"]]
    assert w.api.get(f"{EXPS}/{elsewhere['id']}", headers=h).status_code == 404
    assert w.api.delete(f"{EXPS}/{elsewhere['id']}", headers=h).status_code == 404
    r = w.api.post(
        EXPS, headers=h,
        json={"location_id": str(w.loc2), "category_id": str(w.cat("Luz")), "amount": 1, "payment_method": "cash"},
    )  # fmt: skip
    assert r.status_code == 404
    assert w.api.get(f"{EXPS}/{mine['id']}", headers=h).status_code == 200


# Who may ------------------------------------------------------------------------------------
def _routes(w: World) -> list[tuple[str, str, dict[str, Any]]]:
    e, c = uuid4(), uuid4()
    new = {"location_id": str(w.loc), "category_id": str(c), "amount": 1, "payment_method": "cash"}
    return [
        ("GET", CATS, {}), ("POST", CATS, {"json": {"name": "Nueva"}}), ("GET", f"{CATS}/{c}", {}),
        ("PATCH", f"{CATS}/{c}", {"json": {"name": "N"}}), ("DELETE", f"{CATS}/{c}", {}),
        ("GET", EXPS, {}), ("POST", EXPS, {"json": new}), ("GET", f"{EXPS}/{e}", {}),
        ("PATCH", f"{EXPS}/{e}", {"json": {"amount": 1}}), ("DELETE", f"{EXPS}/{e}", {}),
    ]  # fmt: skip


@pytest.mark.parametrize("role", ["waiter", "manager", "cashier", "kitchen"])
def test_a_role_without_finance_gets_403_on_every_finance_route_and_writes_nothing(
    w: World, role: str
) -> None:
    sub = w.member(role)
    for method, url, kw in _routes(w):
        r = w.api.request(method, url, headers=w.as_(sub), **kw)
        assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden"), (
            role,
            method,
            url,
            r.text,
        )
    assert (
        w.one("select count(*) from public.expense_category where tenant_id = %s", w.mine.tenant)
        == 9
    )
    assert w.one("select count(*) from public.expense where tenant_id = %s", w.mine.tenant) == 0


def test_the_database_refuses_a_pin_session_even_for_a_role_that_holds_finance(
    w: World, db_url: str
) -> None:
    """The route refuses a PIN first (below); this is the database's own recheck: the claims of
    a PIN session of an owner, calling the functions as `authenticated`."""
    import json

    claims = {"sub": str(uuid4()), "role": "authenticated", "app_user_id": str(w.mine.user),
              "tenant_id": str(w.mine.tenant), "app_role": "owner", "session": "pin"}  # fmt: skip
    for call in ("app.read_expenses(null, '00000000-0000-0000-0000-000000000000', 5)",
                 "app.create_expense_category('{\"name\": \"x\"}'::jsonb)"):  # fmt: skip
        with psycopg.connect(db_url) as conn:
            conn.execute("set local role authenticated")
            conn.execute("select set_config('request.jwt.claims', %s, true)", (json.dumps(claims),))
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                conn.execute(f"select * from {call}")


@pytest.fixture
def pins(rig: Rig, db_url: str) -> Iterator[Pins]:
    with pin_rig(rig, db_url) as p:
        yield p


def test_a_pin_session_gets_403_on_every_finance_route(pins: Pins) -> None:
    pin = pins.staff_token(pins.session())
    new = {
        "location_id": str(pins.rig.here),
        "category_id": str(uuid4()),
        "amount": 1,
        "payment_method": "cash",
    }
    e = uuid4()
    for method, url, kw in (
        ("GET", CATS, {}), ("POST", CATS, {"json": {"name": "Nueva"}}), ("GET", f"{CATS}/{e}", {}),
        ("PATCH", f"{CATS}/{e}", {"json": {"name": "N"}}), ("DELETE", f"{CATS}/{e}", {}),
        ("GET", EXPS, {}), ("POST", EXPS, {"json": new}), ("GET", f"{EXPS}/{e}", {}),
        ("PATCH", f"{EXPS}/{e}", {"json": {"amount": 1}}), ("DELETE", f"{EXPS}/{e}", {}),
    ):  # fmt: skip
        r = pins.api.request(method, url, headers=auth(pin), **kw)
        assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden"), (
            method,
            url,
            r.text,
        )
