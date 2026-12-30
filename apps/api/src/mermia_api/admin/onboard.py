"""Brings one tenant to what its onboarding spec says (MR-30), inside the caller's transaction.

Runs on the postgres connection (the admin URL): the identity tables are class X, so no client
role can write them, and the script is the concierge path that does. Natural keys, so a rerun
creates nothing twice:
- tenant: only its pinned id. Without an id the tenant is created, and a tenant with the same
  normalized name is refused: a name match must never hand an existing restaurant to a new
  owner. The CLI prints the id to pin after the first real run;
- location: its pinned id (must be in the tenant), or its normalized name in the tenant. Two
  spec entries that resolve to the same row are refused;
- app_user: phone_e164 (unique, canonical). An existing phone under another name is refused
  (most likely a typo). A user who is a member of another tenant is refused: an account
  belongs to one tenant (TM-148), so they need their own account for this one;
- membership: (tenant_id, user_id) (unique); channel_identity: (whatsapp, wa_id) (unique);
- source: one sr_report and one manual source per location (MR-25 decision 4), if missing.

Nothing is deleted: locations and members in the database but not in the spec are kept, and
the notes warn that those members keep their access. Every created or updated row gets an
audit_log row (actor_kind system, request_id `mermia_api.admin:<operator>:<run id>`), with no
phone number, wa_id or email in before/after (an email change is logged as email_changed). The
WhatsApp identity is created verified: the operator confirmed the number during onboarding.
Consent (consent_log) is not recorded here; the user gives it on WhatsApp (MR-29).

TM-152: a new tenant gets its full `settings` (DEFAULT_SETTINGS; the tax zone sets the IVA) and a
rerun never touches them. A location is made by `app.insert_location`, the function the API's
`POST /v1/locations` uses too. A user may have no phone (then the natural key is the email, and
there is no WhatsApp). An owner or manager with an email and no `auth_user_id` is invited to
Supabase Auth after all the database work, and the id it returns is saved in the same transaction;
one who has an id is never invited again, and an account is never linked by matching an email.
A failed invitation raises and the CLI rolls everything back. With no inviter (--dry-run) nobody
is invited. An invitation sent before a later one fails stays in Supabase Auth: delete it there
before the rerun (Supabase refuses to invite an email twice).
"""

from __future__ import annotations

import datetime as dt
import json
import re
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal
from uuid import UUID

import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

from mermia_api.admin.invite import InviteError, Inviter
from mermia_api.admin.spec import (
    DEFAULT_TIMEZONE,
    INVITED_ROLES,
    WEEKDAY_NAMES,
    LocationSpec,
    OnboardingSpec,
    TenantSpec,
    UserSpec,
    mask_phone,
)
from mermia_api.phone import wa_id
from mermia_contracts.keys import normalize_name

ACTOR = "mermia_api.admin"
SOURCE_KINDS = ("sr_report", "manual")
LOCK_KEY = "mermia_api.admin"
OPERATOR = re.compile(r"^[a-z0-9][a-z0-9._-]{1,39}$")

Action = Literal["created", "updated", "unchanged"]
Conn = psycopg.Connection[Any]

AUDIT_ENTITY = {
    "tenant": "tenant",
    "location": "location",
    "source": "source",
    "user": "app_user",
    "whatsapp": "channel_identity",
    "membership": "membership",
    "invite": "app_user",
}
AUDIT_VERB = {"created": "create", "updated": "update"}


# The settings a new tenant starts with: the shape of tamal_contracts TenantSettings without
# `version`, with the demo restaurant's values (supabase/seed.sql). default_tax_rate is set per
# tax zone. (pos/documents.py `_SETTINGS_DEFAULTS` is the POS's own and stays as it is.)
TAX_RATE = {"general": "0.16", "border": "0.08"}
DEFAULT_SETTINGS: dict[str, Any] = {
    "currency": "MXN",
    "default_tax_rate": "0.16",
    "prices_include_tax": True,
    "target_food_cost_pct": "32",
    "card_fee_pct": "3.5",
    "tip_presets_pct": ["10", "15", "20"],
    "variance_tolerance_pct": "3",
    "void_reasons": [
        {"code": "customer_changed_mind", "label_es": "El cliente cambió de opinión"},
        {"code": "wrong_item", "label_es": "Se capturó mal"},
        {"code": "out_of_stock", "label_es": "Se acabó"},
        {"code": "quality", "label_es": "Problema de calidad"},
    ],
    "discount_reasons": [
        {"code": "house", "label_es": "Cortesía de la casa"},
        {"code": "complaint", "label_es": "Queja del cliente"},
        {"code": "staff_meal", "label_es": "Comida de personal"},
        {"code": "promo", "label_es": "Promoción"},
    ],
    "cash_movement_reasons": [
        {"code": "supplier_payment", "label_es": "Pago a proveedor"},
        {"code": "supplies", "label_es": "Compra de insumos"},
        {"code": "tips_payout", "label_es": "Reparto de propinas"},
        {"code": "bank_deposit", "label_es": "Depósito al banco"},
        {"code": "change_fund", "label_es": "Cambio"},
        {"code": "typo", "label_es": "Error de captura"},
    ],
    "waste_reasons": [
        {"code": "expired", "label_es": "Caducó"},
        {"code": "dropped", "label_es": "Se cayó"},
        {"code": "prep_error", "label_es": "Error de preparación"},
        {"code": "returned", "label_es": "Lo devolvió el cliente"},
    ],
    "chart_colors": {
        "supplies": "naranja",
        "payroll": "lila",
        "expenses": "celeste",
        "fixed_costs": "amarillo",
        "commissions": "rosa",
        "dish_cost": "naranja",
    },
}


def tenant_settings(tax_zone: str) -> dict[str, Any]:
    return {**DEFAULT_SETTINGS, "default_tax_rate": TAX_RATE[tax_zone]}


class OnboardingError(ValueError):
    """The spec cannot be applied safely; nothing was saved."""


@dataclass(frozen=True)
class Change:
    entity: str  # a key of AUDIT_ENTITY
    label: str  # what the operator reads; never a full phone number
    action: Action
    entity_id: UUID
    detail: str = ""
    before: Mapping[str, Any] | None = field(default=None, repr=False)
    after: Mapping[str, Any] | None = field(default=None, repr=False)


@dataclass(frozen=True)
class Summary:
    run_id: UUID
    tenant_id: UUID
    tenant_name: str
    changes: tuple[Change, ...]
    notes: tuple[str, ...]
    audit_rows: int


def check_operator(value: str) -> str:
    """The operator's handle for the audit trail: lower case, 2-40 of a-z 0-9 . _ -."""
    if not OPERATOR.match(value):
        raise ValueError("operator must be a short handle like 'guillermo' (a-z, 0-9, . _ -)")
    return value


def onboard(
    conn: Conn, spec: OnboardingSpec, *, operator: str, inviter: Inviter | None = None
) -> Summary:
    """Applies the spec in the caller's transaction; the caller commits or rolls back.
    `inviter` None invites nobody (a dry run): the notes say who would be invited."""
    check_operator(operator)
    conn.execute("select pg_advisory_xact_lock(hashtextextended(%s, 0))", (LOCK_KEY,))
    run_id = uuid.uuid4()
    tenant = _tenant(conn, spec.tenant)
    changes: list[Change] = [tenant]
    notes: list[str] = []
    loc_ids = _locations(conn, tenant.entity_id, spec.locations, changes, notes)
    for loc in spec.locations:
        changes += _sources(conn, tenant.entity_id, loc_ids[normalize_name(loc.name)], loc.name)
    user_ids = []
    for user in spec.users:
        user_id = _user(conn, tenant.entity_id, user, changes, notes)
        user_ids.append(user_id)
        if user.phone is not None:
            changes.append(_whatsapp(conn, user_id, user))
        changes.append(_membership(conn, tenant.entity_id, user_id, user, loc_ids))
    notes += _members_not_in_spec(conn, tenant.entity_id, user_ids)
    for user, user_id in zip(spec.users, user_ids, strict=True):
        _invite(conn, user, user_id, inviter, changes, notes)
    audited = _audit(conn, tenant.entity_id, f"{ACTOR}:{operator}:{run_id}", changes)
    return Summary(
        run_id, tenant.entity_id, spec.tenant.name, tuple(changes), tuple(notes), audited
    )


# Generic row helpers ---------------------------------------------------------------------------


def _insert(conn: Conn, table: str, values: Mapping[str, Any]) -> UUID:
    query = sql.SQL("insert into public.{} ({}) values ({}) returning id").format(
        sql.Identifier(table),
        sql.SQL(", ").join(map(sql.Identifier, values)),
        sql.SQL(", ").join(sql.Placeholder() * len(values)),
    )
    row = conn.execute(query, list(values.values())).fetchone()
    assert row is not None
    return row[0]  # type: ignore[no-any-return]


def _sync(
    conn: Conn, table: str, row_id: UUID, current: Mapping[str, Any], desired: Mapping[str, Any]
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Updates the columns whose desired value differs; returns (before, after) of those."""
    after = {k: v for k, v in desired.items() if current[k] != v}
    if after:
        assignments = sql.SQL(", ").join(
            sql.SQL("{} = %s").format(sql.Identifier(k)) for k in after
        )
        conn.execute(
            sql.SQL("update public.{} set {} where id = %s").format(
                sql.Identifier(table), assignments
            ),
            [*after.values(), row_id],
        )
    return {k: current[k] for k in after}, after


def _upsert(
    conn: Conn,
    table: str,
    found: tuple[UUID, Mapping[str, Any]] | None,
    desired: Mapping[str, Any],
    insert_extra: Mapping[str, Any],
) -> tuple[UUID, Action, dict[str, Any] | None, dict[str, Any]]:
    """Inserts desired + insert_extra when nothing was found, else syncs desired."""
    if found is None:
        values = {**insert_extra, **desired}
        return _insert(conn, table, values), "created", None, dict(desired)
    row_id, current = found
    before, after = _sync(conn, table, row_id, current, desired)
    return row_id, ("updated" if after else "unchanged"), before, after


def _given(**values: Any) -> dict[str, Any]:
    """The optional fields the spec states; None means the spec leaves the column as it is."""
    return {k: v for k, v in values.items() if v is not None}


def _closed_detail(days: Sequence[int]) -> str:
    if not days:
        return "abre todos los días"
    return "cierra: " + ", ".join(WEEKDAY_NAMES[d - 1] for d in days)


# Tenant and locations --------------------------------------------------------------------------


def _tenant(conn: Conn, spec: TenantSpec) -> Change:
    rows = conn.execute("select id, name, rfc from public.tenant").fetchall()
    if spec.id is not None:
        matches = [r for r in rows if r[0] == spec.id]
        if not matches:
            raise OnboardingError(f"no tenant with id {spec.id}")
    else:
        same_name = [str(r[0]) for r in rows if normalize_name(r[1]) == normalize_name(spec.name)]
        if same_name:
            raise OnboardingError(
                f"a tenant named like {spec.name!r} already exists ({', '.join(same_name)});"
                " to update it, put its id in tenant.id; for a new restaurant, change the name"
            )
        matches = []
    found = (matches[0][0], {"name": matches[0][1], "rfc": matches[0][2]}) if matches else None
    desired = {"name": spec.name, **_given(rfc=spec.rfc)}
    settings = {"settings": Jsonb(tenant_settings(spec.tax_zone))}  # a new tenant only
    tid, action, before, after = _upsert(conn, "tenant", found, desired, settings)
    if action == "created":  # TM-193: the nine default expense categories
        conn.execute("select app.seed_expense_categories(%s)", (tid,))
    return Change("tenant", spec.name, action, tid, before=before, after=after)


def _locations(
    conn: Conn,
    tenant_id: UUID,
    specs: Sequence[LocationSpec],
    changes: list[Change],
    notes: list[str],
) -> dict[str, UUID]:
    """Creates or updates each location; returns normalized name -> id."""
    cols = ("name", "timezone", "address", "sr_version", "sr_edition", "closed_weekdays")
    rows = {
        r[0]: dict(zip(cols, r[1:], strict=True))
        for r in conn.execute(
            "select id, name, timezone, address, sr_version, sr_edition, closed_weekdays"
            " from public.location"
            " where tenant_id = %s",
            (tenant_id,),
        )
    }
    ids: dict[str, UUID] = {}
    for loc in specs:
        found_id = _find_location(rows, loc)
        if found_id is not None and found_id in ids.values():
            raise OnboardingError(
                f"{loc.name!r} and another spec location resolve to the same location"
                f" ({rows[found_id]['name']!r}); rename in one run, add the new one in the next"
            )
        if found_id is None and loc.closed_weekdays is None:
            raise OnboardingError(
                f"{loc.name}: di qué días cierra (closed_days: [] o ninguno si abre todos los días)"
            )
        timezone = loc.timezone or (None if found_id else DEFAULT_TIMEZONE)
        desired = {
            "name": loc.name,
            **_given(
                timezone=timezone,
                address=loc.address,
                sr_version=loc.sr_version,
                sr_edition=loc.sr_edition,
                closed_weekdays=loc.closed_weekdays,  # a list: [] is a value, and == the stored one
            ),
        }
        if found_id is None:
            made = conn.execute(
                "select app.insert_location(%s, %s)", (tenant_id, Jsonb(desired))
            ).fetchone()
            assert made is not None
            lid, before, after = made[0], None, dict(desired)
            action: Action = "created"
        else:
            lid, action, before, after = _upsert(
                conn, "location", (found_id, rows[found_id]), desired, {}
            )
        ids[normalize_name(loc.name)] = lid
        detail = _closed_detail(after["closed_weekdays"]) if "closed_weekdays" in after else ""
        changes.append(
            Change("location", loc.name, action, lid, detail, before=before, after=after)
        )
    notes += [
        f"location {row['name']!r} is not in the spec (kept)"
        for lid, row in rows.items()
        if lid not in ids.values()
    ]
    return ids


def _find_location(rows: Mapping[UUID, Mapping[str, Any]], loc: LocationSpec) -> UUID | None:
    if loc.id is not None:
        if loc.id not in rows:
            raise OnboardingError(f"no location with id {loc.id} in this tenant")
        return loc.id
    matches = [
        lid for lid, r in rows.items() if normalize_name(r["name"]) == normalize_name(loc.name)
    ]
    if len(matches) > 1:
        raise OnboardingError(
            f"{len(matches)} locations are named like {loc.name!r}; pin one with id"
        )
    return matches[0] if matches else None


def _sources(conn: Conn, tenant_id: UUID, location_id: UUID, label: str) -> list[Change]:
    out = []
    for kind in SOURCE_KINDS:
        row = conn.execute(
            """select id from public.source where tenant_id = %s and location_id = %s
               and kind = %s order by created_at, id limit 1""",
            (tenant_id, location_id, kind),
        ).fetchone()
        if row is not None:
            out.append(Change("source", f"{label} {kind}", "unchanged", row[0]))
            continue
        values = {
            "tenant_id": tenant_id,
            "location_id": location_id,
            "kind": kind,
            "status": "active",
        }
        sid = _insert(conn, "source", {**values, "config": Jsonb({})})
        out.append(Change("source", f"{label} {kind}", "created", sid, after=values))
    return out


# Users -----------------------------------------------------------------------------------------


def _user(
    conn: Conn, tenant_id: UUID, user: UserSpec, changes: list[Change], notes: list[str]
) -> UUID:
    label, phone = user.name, _who(user)
    row = _find_user(conn, user, phone)
    desired = {"name": user.name, **_given(email=user.email)}
    if row is None:
        if user.existing_user:
            raise OnboardingError(f"{label}: existing_user is set but no user has {phone}")
        new_id = _insert(conn, "app_user", {"phone_e164": user.phone, **desired})
        changes.append(Change("user", label, "created", new_id, phone, after=_redact(desired)))
        return new_id
    uid: UUID = row[0]
    name, email = row[1], row[2]
    if normalize_name(name) != normalize_name(user.name):
        raise OnboardingError(
            f"{phone} already belongs to {name!r}; check the number (spec says {user.name!r})"
        )
    others, member_here = _tenants_of(conn, uid, tenant_id)
    if others and not member_here:
        raise OnboardingError(
            f"{phone} is {name!r}, a member of another tenant; an account belongs to one tenant,"
            " so they need their own account (another phone) for this one"
        )
    before, after = _sync(conn, "app_user", uid, {"name": name, "email": email}, desired)
    action: Action = "updated" if after else "unchanged"
    changes.append(
        Change(
            "user",
            label,
            action,
            uid,
            phone,
            before=_redact(before, mark=False),
            after=_redact(after),
        )
    )
    return uid


def _who(user: UserSpec) -> str:
    """How a user is named in output: a masked phone, or none (an email is never printed)."""
    return mask_phone(user.phone) if user.phone else "(email only)"


def _find_user(conn: Conn, user: UserSpec, who: str) -> tuple[Any, ...] | None:
    """By phone; a user with no phone is found by email (the same email twice is refused)."""
    if user.phone:
        return conn.execute(
            "select id, name, email from public.app_user where phone_e164 = %s", (user.phone,)
        ).fetchone()
    rows = conn.execute(
        "select id, name, email from public.app_user where lower(email) = %s", (user.email,)
    ).fetchall()
    if len(rows) > 1:
        raise OnboardingError(f"{user.name}: {len(rows)} users have that email; pin one by phone")
    return rows[0] if rows else None


def _invite(
    conn: Conn,
    user: UserSpec,
    user_id: UUID,
    inviter: Inviter | None,
    changes: list[Change],
    notes: list[str],
) -> None:
    """Invites an owner or manager who has no Supabase Auth account yet and saves its id."""
    if user.role not in INVITED_ROLES or user.email is None:
        return
    row = conn.execute(
        "select auth_user_id from public.app_user where id = %s", (user_id,)
    ).fetchone()
    assert row is not None
    if row[0] is not None:  # shortcut: whether they accepted needs another call to Auth
        notes.append(f"{user.name}: already invited")
        return
    if inviter is None:
        notes.append(f"{user.name}: would be invited (dry run)")
        return
    try:
        auth_id = inviter.invite(user.email)
    except InviteError as e:
        sent = [c.label for c in changes if c.entity == "invite"]
        if not sent:
            raise
        raise InviteError(
            f"{e}. Already invited in this run (by name; delete those accounts in Supabase Auth"
            f" before rerunning): {', '.join(sent)}"
        ) from None
    conn.execute("update public.app_user set auth_user_id = %s where id = %s", (auth_id, user_id))
    changes.append(
        Change(
            "invite",
            user.name,
            "updated",
            user_id,
            "invited, not yet accepted",
            before={"invited": False},
            after={"invited": True},
        )
    )
    notes.append(f"{user.name}: invited, not yet accepted")


def _redact(values: Mapping[str, Any], *, mark: bool = True) -> dict[str, Any]:
    """Audit form of app_user values: the email itself never goes to the tenant's audit_log."""
    out = {k: v for k, v in values.items() if k != "email"}
    return {**out, "email_changed": True} if mark and "email" in values else out


def _tenants_of(conn: Conn, user_id: UUID, tenant_id: UUID) -> tuple[int, bool]:
    """(how many other tenants the user is a member of, whether they are a member of this one)."""
    row = conn.execute(
        """select count(*) filter (where tenant_id <> %s), bool_or(tenant_id = %s)
           from public.membership where user_id = %s""",
        (tenant_id, tenant_id, user_id),
    ).fetchone()
    assert row is not None
    return int(row[0]), bool(row[1])


def _whatsapp(conn: Conn, user_id: UUID, user: UserSpec) -> Change:
    assert user.phone is not None
    label, phone = user.name, mask_phone(user.phone)
    row = conn.execute(
        """select id, user_id, verified_at from public.channel_identity
           where channel = 'whatsapp' and external_id = %s""",
        (wa_id(user.phone),),
    ).fetchone()
    if row is not None and row[1] != user_id:
        raise OnboardingError(f"WhatsApp {phone} is linked to another user")
    audit = {"channel": "whatsapp", "user_id": user_id, "verified": True}
    if row is None:
        values = {
            "user_id": user_id,
            "channel": "whatsapp",
            "external_id": wa_id(user.phone),
            "verified_at": dt.datetime.now(dt.UTC),
        }
        return Change(
            "whatsapp",
            label,
            "created",
            _insert(conn, "channel_identity", values),
            phone,
            after=audit,
        )
    if row[2] is None:
        conn.execute(
            "update public.channel_identity set verified_at = now() where id = %s", (row[0],)
        )
        return Change(
            "whatsapp", label, "updated", row[0], phone, before={"verified": False}, after=audit
        )
    return Change("whatsapp", label, "unchanged", row[0], phone)


def _membership(
    conn: Conn, tenant_id: UUID, user_id: UUID, user: UserSpec, loc_ids: Mapping[str, UUID]
) -> Change:
    scope = (
        None
        if user.all_locations
        else sorted({loc_ids[normalize_name(n)] for n in user.location_names}, key=str)
    )
    desired = {
        "role": user.role.value,
        "location_ids": scope,
        "all_locations": scope is None,
        "can_approve": list(user.approvals),
    }
    row = conn.execute(
        """select id, role::text, location_ids, all_locations, can_approve from public.membership
           where tenant_id = %s and user_id = %s""",
        (tenant_id, user_id),
    ).fetchone()
    found = None
    if row is not None:
        current_scope = None if row[2] is None else sorted(row[2], key=str)
        found = (
            row[0],
            {
                "role": row[1],
                "location_ids": current_scope,
                "all_locations": row[3],
                "can_approve": row[4],
            },
        )
    mid, action, before, after = _upsert(
        conn, "membership", found, desired, {"tenant_id": tenant_id, "user_id": user_id}
    )
    where = "all locations" if scope is None else ", ".join(user.location_names)
    detail = f"{user.role.value}, {where}"
    return Change("membership", user.name, action, mid, detail, before=before, after=after)


def _members_not_in_spec(conn: Conn, tenant_id: UUID, user_ids: Sequence[UUID]) -> list[str]:
    rows = conn.execute(
        """select u.name, m.role::text from public.membership m
           join public.app_user u on u.id = m.user_id
           where m.tenant_id = %s and not (m.user_id = any(%s)) order by u.name""",
        (tenant_id, list(user_ids)),
    ).fetchall()
    return [
        f"WARNING: {name} ({role}) is not in the spec but keeps their access (membership and"
        " WhatsApp); a changed phone leaves the old number with access too. Remove by hand."
        for name, role in rows
    ]


# Audit -----------------------------------------------------------------------------------------


def _jsonable(value: Mapping[str, Any] | None) -> Jsonb | None:
    return None if value is None else Jsonb(json.loads(json.dumps(value, default=str)))


def _audit(conn: Conn, tenant_id: UUID, request_id: str, changes: Sequence[Change]) -> int:
    rows = [
        (
            tenant_id,
            f"admin.{c.entity}.{AUDIT_VERB[c.action]}",
            AUDIT_ENTITY[c.entity],
            c.entity_id,
            _jsonable(c.before),
            _jsonable(c.after),
            request_id,
        )
        for c in changes
        if c.action != "unchanged"
    ]
    with conn.cursor() as cur:
        cur.executemany(
            """insert into public.audit_log
               (tenant_id, actor_kind, action, entity_type, entity_id, before, after, request_id)
               values (%s, 'system', %s, %s, %s, %s, %s, %s)""",
            rows,
        )
    return len(rows)
