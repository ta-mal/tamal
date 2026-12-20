"""TM-150: what the conformance walk shares: `Walk` calls the real app and checks each answer
against the contract file's own schema for that status, and `Account` is a made-up tenant with an
owner, in which the walk creates, changes and archives everything the catalog routes make, and
which is removed whole at the end."""

from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid4

import psycopg
from contract_rig import Op, body_schema, concrete, contract, errors, operations
from fastapi.testclient import TestClient
from v1_rig import token

Conn = psycopg.Connection[Any]


def takes_key(op: dict[str, Any]) -> bool:
    """The contract says this route takes an `Idempotency-Key` header."""
    return any(
        p.get("in") == "header" and p.get("name", "").lower() == "idempotency-key"
        for p in op.get("parameters", [])
    )


class Walk:
    def __init__(self, api: TestClient) -> None:
        self.api = api
        self.doc = contract()
        self.ops = operations(self.doc)
        self.hits: set[tuple[str, str, str]] = set()
        """(method, path template, status) of every answer that conformed."""
        self.replays: set[Op] = set()
        """The routes whose success was sent a second time with the same Idempotency-Key."""

    def call(
        self,
        method: str,
        template: str,
        expect: int,
        headers: dict[str, str],
        *,
        params: dict[str, Any] | None = None,
        body: Any = None,
        files: dict[str, Any] | None = None,
        form: dict[str, str] | None = None,
        **ids: Any,
    ) -> Any:
        """Call the real app and check status and body against the contract: the status is one
        the contract lists for the route, and the body conforms to its schema (no body for a
        status that has none)."""
        url = concrete(template, **{k: str(v) for k, v in ids.items()})
        op = self.ops[(method, template)]
        keyed = expect < 300 and takes_key(op)
        sent = {**headers, "Idempotency-Key": f"tm589-{uuid4()}"} if keyed else headers
        first = self._answer(method, template, url, expect, sent, params, body, files, form)
        if keyed:
            # the same key again: the stored answer comes back, and it too must be the contract's
            again = self._answer(method, template, url, expect, sent, params, body, files, form)
            assert again == first, f"{method} {template}: the replay differs from the first answer"
            self.replays.add((method, template))
        return first

    def _answer(
        self,
        method: str,
        template: str,
        url: str,
        expect: int,
        headers: dict[str, str],
        params: dict[str, Any] | None,
        body: Any,
        files: dict[str, Any] | None = None,
        form: dict[str, str] | None = None,
    ) -> Any:
        r = self.api.request(
            method, url, headers=headers, params=params, json=body, files=files, data=form
        )
        assert r.status_code == expect, f"{method} {url}: {r.status_code} {r.text[:400]}"
        op = self.ops[(method, template)]
        code = str(r.status_code)
        assert code in op["responses"], f"{method} {template}: the contract has no {code}"
        schema = body_schema(op, code)
        if schema is None:
            assert r.content == b"", f"{method} {template} {code} sends a body the contract lacks"
        else:
            problems = errors(self.doc, schema, r.json())
            assert not problems, f"{method} {template} {code} breaks the contract: {problems[:6]}"
        self.hits.add((method, template, code))
        return r.json() if r.content else None

    def unreplayed(self, built: set[Op]) -> list[Op]:
        """The built routes that take an Idempotency-Key and were never called twice with one."""
        return sorted(o for o in built if takes_key(self.ops[o]) and o not in self.replays)

    def uncovered(self, built: set[Op]) -> list[Op]:
        """The built routes the walk never saw answer with their success status."""
        won = {(m, p) for m, p, c in self.hits if c in ("200", "201", "204")}
        return sorted(built - won)


@dataclass
class Account:
    """A tenant of its own with one owner who has a Supabase account."""

    admin: Conn
    tenant: UUID = field(default_factory=uuid4)
    user: UUID = field(default_factory=uuid4)
    auth_id: UUID = field(default_factory=uuid4)

    def create(self) -> None:
        self.admin.execute(
            # TM-305: settings saved, or a pairing QR is refused
            "insert into public.tenant (id, name, settings)"
            " values (%s, 'TM-150', app.starter_settings())",
            (self.tenant,),
        )
        self.admin.execute(
            "insert into public.app_user (id, name, auth_user_id) values (%s, 'Prueba', %s)",
            (self.user, self.auth_id),
        )
        self.admin.execute(
            "insert into public.membership (tenant_id, user_id, role, location_ids, all_locations)"
            " values (%s, %s, 'owner', null, true)",
            (self.tenant, self.user),
        )

    @property
    def bearer(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {token(self.auth_id)}"}

    def remove(self) -> None:
        """Every row of the tenant, as the owner of the tables with triggers off (the audit log
        and the sync log refuse deletes), then the person."""
        a = self.admin
        a.execute("set session_replication_role = replica")
        tables = [
            r[0]
            for r in a.execute(
                """select c.table_name from information_schema.columns c
                   join information_schema.tables t using (table_schema, table_name)
                   where c.table_schema = 'public' and c.column_name = 'tenant_id'
                     and t.table_type = 'BASE TABLE' and c.table_name <> 'tenant'"""
            ).fetchall()
        ]
        for table in tables:
            a.execute(f"delete from public.{table} where tenant_id = %s", (self.tenant,))
        a.execute("delete from public.api_idempotency_key where user_id = %s", (self.user,))
        a.execute("delete from public.app_user where id = %s", (self.user,))
        a.execute("delete from public.tenant where id = %s", (self.tenant,))
        a.execute("set session_replication_role = origin")
