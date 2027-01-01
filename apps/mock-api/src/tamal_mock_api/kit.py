"""Small pieces every router uses: auth placeholders, errors, pages and the CRUD factory.

No `from __future__ import annotations` here: the CRUD factory builds handlers whose
parameter types are classes passed in at runtime, and FastAPI must see the real classes.
"""

from collections.abc import Callable, Sequence
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from tamal_contracts.common import ErrorBody, ErrorCode, ErrorDetail, ErrorResponse, Model, Page
from tamal_contracts.permissions import Permission

user_bearer = HTTPBearer(
    scheme_name="userAuth",
    auto_error=False,
    description="A person's session token (Supabase Auth JWT). Mock: `mock-<role>` picks a role.",
)
device_bearer = HTTPBearer(
    scheme_name="deviceAuth",
    auto_error=False,
    description="The token a POS device got when it was paired. Mock: anything.",
)
UserAuth = Annotated[HTTPAuthorizationCredentials | None, Depends(user_bearer)]
DeviceAuth = Annotated[HTTPAuthorizationCredentials | None, Depends(device_bearer)]

PushKey = Annotated[
    str | None,
    Header(
        description="One key for one set of documents: send the same key every time you try "
        "to push the same documents. It stands for the documents, not for the bytes: "
        "`sent_at` changes on every try and is not compared.",
    ),
]
IdempotencyKey = Annotated[
    str | None,
    Header(
        min_length=1,
        max_length=255,
        description="Send the same key when you retry a create; the first answer is replayed.",
    ),
]
Limit = Annotated[int, Query(ge=1, le=200)]
CursorParam = Annotated[str | None, Query(description="`next_cursor` of the previous page.")]


class ApiError(Exception):
    def __init__(
        self,
        status: int,
        code: ErrorCode,
        message: str,
        message_es: str,
        headers: dict[str, str] | None = None,
        details: list[ErrorDetail] | None = None,
    ) -> None:
        self.status = status
        self.headers = headers
        self.body = ErrorResponse(
            error=ErrorBody(
                code=code, message=message, message_es=message_es, details=details or []
            )
        )


def forbidden() -> ApiError:
    """The real API's words (`mermia_api.v1.errors.forbidden`)."""
    return ApiError(
        403,
        ErrorCode.forbidden,
        "Missing the permission for this operation.",
        "No tienes permiso para hacer esto.",
    )


def not_found(what: str) -> ApiError:
    return ApiError(404, ErrorCode.not_found, f"{what} not found", "No lo encontramos.")


def perm(permission: Permission) -> dict[str, Any]:
    """Route keyword arguments that record which permission the endpoint needs."""
    return {"openapi_extra": {"x-permission": permission.value}}


def page[T](items: Sequence[T], limit: int, cursor: str | None) -> Page[T]:
    start = int(cursor) if cursor and cursor.isdigit() else 0
    chunk = list(items[start : start + limit])
    more = start + limit < len(items)
    return Page[T](items=chunk, next_cursor=str(start + limit) if more else None)


def find[T: Model](items: Sequence[T], item_id: UUID, what: str) -> T:
    for item in items:
        if getattr(item, "id", None) == item_id:
            return item
    raise not_found(what)


def patched[T: Model](resource: T, body: Model) -> T:
    """The resource with the fields the request set, and its version bumped. Not stored."""
    fields = type(resource).model_fields
    changes = {k: v for k, v in body.model_dump(exclude_unset=True).items() if k in fields}
    changes.pop("version", None)
    merged = {**resource.model_dump(), **changes}
    if "version" in fields:
        merged["version"] = merged["version"] + 1
    return type(resource).model_validate(merged)


def crud(
    router: APIRouter,
    path: str,
    noun: str,
    plural: str,
    *,
    tag: str,
    resource: type[Model],
    create: type[Model],
    update: type[Model],
    items: Callable[[], Sequence[Model]],
    build: Callable[[Any], Model],
    read: Permission,
    write: Permission,
    what_es: str,
    can_delete: bool = True,
    can_read: bool = True,
    changed: Callable[[Any], None] | None = None,
    shown: Callable[[Any, HTTPAuthorizationCredentials | None], Model] | None = None,
    settle: Callable[[Any, Any], Any] | None = None,
    listed: bool = True,
    patch: Callable[[Any, Any], Any] = patched,
    archive: Callable[[Any], None] | None = None,
    guard: Callable[[HTTPAuthorizationCredentials | None], None] | None = None,
    once: Callable[[str | None, str, Callable[[], Any]], Any] | None = None,
) -> None:
    """Register list, create, read, update and archive for one resource.

    The mock answers from the demo restaurant and stores nothing: a create echoes what it
    would have saved, an update returns the demo row with the change applied. `changed` is
    for the few resources the mock does remember: it is given the updated row. `guard` (TM-1934)
    is given the caller's token before a create, update or archive, and raises the real API's
    `403` for a role without the write permission; without it the mock answers every role.
    `shown` is what the caller may see of a row, given their token (an ingredient's cost needs
    `costing.read`).
    `listed=False` leaves out the list route: the caller registers its own, with filters;
    `can_read=False` the read by id, for a resource the contract only lists. `patch` is for an
    update with a field the resource does not have (an ingredient's `unit_cost`). `archive` is
    for a resource the mock remembers as archived: it is given the row. `once` answers a create
    again for the same `Idempotency-Key`, as the real API does.
    """
    label = noun.replace("_", " ")

    def show(row: Model, auth: HTTPAuthorizationCredentials | None) -> Model:
        return row if shown is None else shown(row, auth)

    if listed:

        @router.get(
            path,
            name=f"list_{plural}",
            tags=[tag],
            summary=f"List {plural.replace('_', ' ')}",
            **perm(read),
        )
        def list_(
            auth: UserAuth,
            limit: Limit = 100,
            cursor: CursorParam = None,
            include_inactive: Annotated[
                bool, Query(description="Also return archived rows.")
            ] = False,
        ) -> Page[resource]:  # type: ignore[valid-type]
            rows = [r for r in items() if include_inactive or getattr(r, "is_active", True)]
            return page([show(row, auth) for row in rows], limit, cursor)

    @router.post(
        path,
        name=f"create_{noun}",
        tags=[tag],
        summary=f"Create a {label}",
        status_code=201,
        **perm(write),
    )
    def create_(body: create, auth: UserAuth, idempotency_key: IdempotencyKey = None) -> resource:  # type: ignore[valid-type]
        if guard is not None:
            guard(auth)
        if once is None:
            return show(build(body), auth)
        said = f"{path} {body.model_dump_json()}"  # type: ignore[attr-defined]
        return show(once(idempotency_key, said, lambda: build(body)), auth)

    if can_read:

        @router.get(
            path + "/{id}", name=f"get_{noun}", tags=[tag], summary=f"Read a {label}", **perm(read)
        )
        def get_(id: UUID, auth: UserAuth) -> resource:  # type: ignore[valid-type]
            return show(find(items(), id, what_es), auth)

    @router.patch(
        path + "/{id}",
        name=f"update_{noun}",
        tags=[tag],
        summary=f"Update a {label}",
        **perm(write),
    )
    def update_(id: UUID, body: update, auth: UserAuth) -> resource:  # type: ignore[valid-type]
        if guard is not None:
            guard(auth)
        old = find(items(), id, what_es)
        row = patch(old, body)
        if settle is not None:
            row = settle(old, row)
        if changed is not None:
            changed(row)
        return show(row, auth)

    if can_delete:

        @router.delete(
            path + "/{id}",
            name=f"archive_{noun}",
            tags=[tag],
            status_code=204,
            **perm(write),
            summary=f"Archive a {label}",
            description="Hides it from now on. History that points at it is kept.",
        )
        def archive_(id: UUID, auth: UserAuth) -> Response:
            if guard is not None:
                guard(auth)
            row = find(items(), id, what_es)
            if archive is not None:
                archive(row)
            return Response(status_code=204)
