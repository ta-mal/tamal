"""Session, settings, people, devices, menu and floor: what the back office sets up."""

import datetime as dt
from typing import Annotated, Any
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.security import HTTPAuthorizationCredentials

from tamal_contracts import API_VERSION
from tamal_contracts import catalog as c
from tamal_contracts import identity as i
from tamal_contracts.common import ErrorCode, ErrorDetail, ErrorResponse, Page
from tamal_contracts.permissions import Permission as P
from tamal_contracts.permissions import Role
from tamal_mock_api import demo
from tamal_mock_api.devices import (
    DEVICES,
    SETTINGS_NOT_SAVED,
    SETTINGS_NOT_SAVED_ASK,
    UNSAVED_MANAGER_TOKEN,
    UNSAVED_SETTINGS_TOKEN,
)
from tamal_mock_api.inventory import SCOPE, in_scope
from tamal_mock_api.kit import (
    ApiError,
    CursorParam,
    IdempotencyKey,
    Limit,
    UserAuth,
    crud,
    find,
    forbidden,
    page,
    patched,
    perm,
    user_bearer,
)
from tamal_mock_api.sales_review_rules import UNLINKED_TOKEN
from tamal_mock_api.state import STATE, shown_menu
from tamal_pos_core.availability import shown_available


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


router = APIRouter(prefix="/v1", dependencies=[Depends(user_bearer), Depends(in_scope)])
public = APIRouter(prefix="/v1")


@public.get(
    "/health",
    tags=["Session"],
    summary="Is the server there",
    description="Needs no token: for the app's own check that it reaches the server, also "
    "before a device is paired and while it is locked.",
)
def get_health() -> i.Health:
    return i.Health(
        api_version=API_VERSION,
        min_app_version=demo.POS_SETTINGS.min_app_version,
        server_time=_now(),
    )


# Session -------------------------------------------------------------------------------------


@router.get("/me", tags=["Session"], summary="Who am I and what may I see")
def get_me(auth: UserAuth) -> i.Me:
    """The app builds its navigation from `permissions`. Mock: send `Authorization: Bearer
    mock-waiter` (or any other role) to see the app as that role; the default is the owner."""
    return me_of(auth.credentials if auth else "")


def me_of(token: str) -> i.Me:
    """The session behind a user token: a PIN session, a `mock-<role>` login, else the owner."""
    pin_session = DEVICES.me(token)
    if pin_session is not None:
        return pin_session
    if token == UNLINKED_TOKEN:  # a manager with no PIN linked to the account yet (#346)
        return demo.me(Role.manager).model_copy(update={"staff_id": None})
    role = Role.owner
    if token == UNSAVED_MANAGER_TOKEN:
        role = Role.manager
    elif token.startswith("mock-") and token[5:] in Role.__members__:
        role = Role(token[5:])
    return demo.me(role)


@router.get(
    "/settings", tags=["Settings"], summary="Read the restaurant's settings", **perm(P.catalog_read)
)
def get_settings() -> i.TenantSettings:
    return STATE.settings[1]


@router.patch(
    "/settings",
    tags=["Settings"],
    summary="Change the restaurant's settings",
    **perm(P.settings_manage),
)
def update_settings(body: i.TenantSettingsUpdate, auth: UserAuth) -> i.TenantSettings:
    """The mock remembers it: POS devices get the new settings in their next pull."""
    sent = {k: v for k, v in body.model_dump(exclude_unset=True).items() if v is not None}
    if not set(sent) - {"version"}:
        raise ApiError(422, ErrorCode.validation_error, "send at least one setting to change",
                       "No hay ajustes que guardar.")  # fmt: skip
    current = STATE.settings[1]
    if body.version is not None and body.version != current.version:
        raise ApiError(
            409,
            ErrorCode.version_conflict,
            f"The settings are at version {current.version}.",
            "Los ajustes cambiaron desde que los viste. Revísalos otra vez.",
        )
    # A null leaves a field alone, as on the real API.
    settings = patched(current, i.TenantSettingsUpdate.model_validate(sent))
    STATE.change_settings(settings)
    if auth is not None and auth.credentials == UNSAVED_SETTINGS_TOKEN:
        STATE.unsaved_settings_saved = True
    return settings


crud(
    router,
    "/locations",
    "location",
    "locations",
    tag="Settings",
    resource=i.Location,
    create=i.LocationCreate,
    update=i.LocationUpdate,
    # The mock remembers a changed location: POS devices get it in their next pull.
    items=lambda: [STATE.location[1]],
    changed=STATE.change_location,
    read=P.catalog_read,
    write=P.settings_manage,
    what_es="location",
    can_delete=False,
    build=lambda b: i.Location(id=uuid4(), version=1, **b.model_dump()),
)

# Staff and devices ---------------------------------------------------------------------------

_POS_ROLES = (Role.cashier, Role.waiter, Role.kitchen)


def _staff_for(row: i.Staff, auth: UserAuth) -> i.Staff:
    """`editable` for the caller, by the API's role rule (the mock has one location, so the scope
    always holds): an owner any person; an admin anyone but an owner; a manager only POS roles."""
    mine = me_of(auth.credentials if auth else "").role
    ok = mine == Role.owner or (
        row.role != Role.owner
        and (mine == Role.admin or (mine == Role.manager and row.role in _POS_ROLES))
    )
    return row.model_copy(update={"editable": ok})


def _staff_pin_after(old: i.Staff, new: i.Staff) -> i.Staff:
    """As the real API: a place added to a person with a PIN, or a deactivated person brought
    back, clears the PIN (`has_pin` false); a rename or a removed place keeps it."""
    added = set(new.location_ids) - set(old.location_ids)
    woke = new.is_active and not old.is_active
    if old.has_pin and (added or woke):
        return new.model_copy(update={"has_pin": False})
    return new


crud(
    router,
    "/staff",
    "staff_member",
    "staff",
    tag="Staff and devices",
    resource=i.Staff,
    create=i.StaffCreate,
    update=i.StaffUpdate,
    # #1764: the team is kept (`roster.py`): a person added, changed or given up here reaches the
    # tablets of the caller's scope with their next pull; the demo's four are echoed, never kept
    items=lambda: STATE.roster.rows(SCOPE.get()),
    read=P.staff_manage,
    write=P.staff_manage,
    what_es="staff member",
    build=lambda b: STATE.roster.add(SCOPE.get(), b),
    shown=_staff_for,
    settle=_staff_pin_after,
    changed=lambda row: STATE.roster.change(SCOPE.get(), row),
    archive=lambda row: STATE.roster.give_up(SCOPE.get(), row),
)


@router.put(
    "/staff/{id}/pin",
    tags=["Staff and devices"],
    status_code=204,
    summary="Set a person's PIN",
    description="Write-only. Two active people in one location cannot share a PIN (409).",
    **perm(P.staff_manage),
)
def set_staff_pin(id: UUID, body: i.PinSet) -> Response:
    find(STATE.roster.rows(SCOPE.get()), id, "staff member")
    STATE.roster.set_pin(SCOPE.get(), id, body.pin)
    return Response(status_code=204)


@router.get(
    "/devices", tags=["Staff and devices"], summary="List paired devices", **perm(P.devices_manage)
)
def list_devices(
    request: Request,
    location_id: Annotated[UUID | None, Query()] = None,
    active: Annotated[
        bool,
        Query(description="`true`: leave out un-paired devices (`revoked_at` set) (#653)."),
    ] = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[i.Device]:
    # Mock only, not in the contract: browser tests share this mock and ask for a private list.
    devices = DEVICES.devices_in(request.headers.get("x-mock-scope"))
    if active:
        devices = [d for d in devices if d.revoked_at is None]
    return page(devices, limit, cursor)


@router.post(
    "/devices/pairing-codes",
    tags=["Staff and devices"],
    status_code=201,
    summary="Create a pairing QR for a new device",
    responses={
        422: {
            "model": ErrorResponse,
            "description": "`settings_not_saved`: the restaurant's settings are not saved yet "
            "(save them with `PATCH /v1/settings` first). `validation_error`: a bad body.",
        }
    },
    **perm(P.devices_manage),
)
def create_pairing_code(
    body: i.PairingCodeCreate, auth: UserAuth, request: Request
) -> i.PairingCode:
    """A one-time token for the manager's phone to draw as a QR (`qr_text`), good for 5
    minutes and for one device, which gets the name chosen here. With `way` `typed` (#319) it
    is a short code to type on a register with no camera instead, and `qr_text` is null. Mock: the
    token `mock-owner-unsaved-settings` stands for a restaurant that never saved its settings,
    until it changes them (#305). It ends the earlier unused code for the same location and
    device name (#624)."""
    if (
        auth is not None
        and auth.credentials in (UNSAVED_SETTINGS_TOKEN, UNSAVED_MANAGER_TOKEN)
        and not STATE.unsaved_settings_saved
    ):
        can_save = P.settings_manage in me_of(auth.credentials).permissions
        words = SETTINGS_NOT_SAVED if can_save else SETTINGS_NOT_SAVED_ASK
        raise ApiError(422, ErrorCode.settings_not_saved, *words)
    return DEVICES.new_code(body, request.headers.get("x-mock-scope"))


def _caller_address(request: Request) -> str:
    return request.client.host if request.client else "unknown"


_PAIRING_ERRORS: dict[int | str, dict[str, Any]] = {
    404: {"model": ErrorResponse, "description": "`pairing_code_invalid`: no such code."},
    409: {"model": ErrorResponse, "description": "`pairing_code_used`: another device used it."},
    410: {"model": ErrorResponse, "description": "`pairing_code_expired`: ask for a new one."},
}
_PAIR_ERRORS: dict[int | str, dict[str, Any]] = {
    **_PAIRING_ERRORS,
    409: {
        "model": ErrorResponse,
        "description": "`pairing_code_used`: another device used it (or the same `device_id` "
        "with another `retry_secret`). `device_id_taken`: this device id is already paired, "
        "at another location or restaurant or still here; make a new id and try again with "
        "the same code, which is not spent.",
    },
}


@public.post(
    "/devices/pairing-codes/lookup",
    tags=["Staff and devices"],
    summary="See what a pairing code is for, without spending it",
    description="No login. Answers the restaurant and the location the code pairs a device "
    "to, so the device can show them (and refuse the wrong location) before it pairs. Counts "
    "towards the same limit of wrong codes as pairing.",
    responses=_PAIRING_ERRORS,
)
def look_up_pairing_code(body: i.PairingCodeLookup, request: Request) -> i.PairingCodeInfo:
    return DEVICES.look_up(body.code, _caller_address(request))


@public.post(
    "/devices/pair",
    tags=["Staff and devices"],
    status_code=201,
    summary="Trade a pairing code for a device token",
    description="No login: the code, scanned from the manager's QR or typed on a register with "
    "no camera, is the credential. It "
    "pairs one device, which gets the name chosen with the code, and expires in 5 minutes. "
    "Safe to repeat: the same code from the same `device_id` with the same `retry_secret` "
    "gets the same answer until the code expires, so a lost answer does not spend the code. "
    "After 5 unknown codes in 10 minutes the caller gets `429` with `Retry-After`.",
    responses=_PAIR_ERRORS,
)
def pair_device(body: i.PairRequest, request: Request) -> i.PairResponse:
    return DEVICES.pair(body, _caller_address(request))


@router.patch(
    "/devices/{id}",
    tags=["Staff and devices"],
    summary="Rename a device",
    description="Changes the name `GET /v1/devices` shows. A name is cosmetic: the last write "
    "wins and `Device` has no version. An un-paired device can be renamed too.",
    **perm(P.devices_manage),
)
def rename_device(id: UUID, body: i.DeviceUpdate) -> i.Device:
    return DEVICES.rename(id, body.name)


@router.delete(
    "/devices/{id}",
    tags=["Staff and devices"],
    status_code=204,
    summary="Un-pair a device",
    description="Its token answers `401 device_revoked` from the next request on. Nothing "
    "on the device is deleted; what it had not sent arrives when it is paired again.",
    **perm(P.devices_manage),
)
def revoke_device(id: UUID) -> Response:
    DEVICES.revoke(id)
    return Response(status_code=204)


# Menu ----------------------------------------------------------------------------------------

MENU = "Menu"


def _remember_category(body: c.MenuCategoryCreate) -> c.MenuCategory:
    """A category made in the menu editor is listed and can hold items (TM-158)."""
    made = c.MenuCategory(id=uuid4(), version=1, **body.model_dump())
    STATE.new_categories.append(made)
    STATE.mark_category(made)  # TM-1934: the tablets get it with their next pull
    return made


def _may_write_categories(auth: HTTPAuthorizationCredentials | None) -> None:
    """TM-1934, as the real API: a category (TM-2116: and a station) is written only with
    `catalog.write`."""
    if P.catalog_write not in me_of(auth.credentials if auth else "").permissions:
        raise forbidden()


def _category_in_use(category: c.MenuCategory) -> ApiError:
    return ApiError(
        409,
        ErrorCode.conflict,
        "The category still has active items or subcategories.",
        "Esta categoría todavía tiene productos o subcategorías activos. "
        "Archívalos o muévelos primero.",
    )


def _hidden_only_when_empty(old: c.MenuCategory, row: c.MenuCategory) -> c.MenuCategory:
    """As the real API: a category with active dishes is not archived (`is_active: false`)."""
    # TODO: #1937 the hidden off-menu item counts here, so its category is never hidden though the
    # back office shows no dish in it; give it its own category or leave it out of this check.
    if old.is_active and not row.is_active:
        held = any(m.is_active and m.category_id == old.id for m in STATE.full_menu())
        if held:
            raise _category_in_use(old)
    return row


def _archive_category(row: c.MenuCategory) -> None:
    _hidden_only_when_empty(row, row.model_copy(update={"is_active": False}))
    STATE.change_category(row.model_copy(update={"is_active": False, "version": row.version + 1}))


crud(
    router,
    "/menu/categories",
    "menu_category",
    "menu_categories",
    tag=MENU,
    resource=c.MenuCategory,
    create=c.MenuCategoryCreate,
    update=c.MenuCategoryUpdate,
    items=STATE.categories,
    changed=STATE.change_category,
    read=P.catalog_read,
    write=P.catalog_write,
    what_es="category",
    build=_remember_category,
    settle=_hidden_only_when_empty,
    archive=_archive_category,
    guard=_may_write_categories,
)


@router.get(
    "/menu/items",
    tags=[MENU],
    summary="List menu items",
    description="`price` is the one in effect at `location_id` today.",
    **perm(P.catalog_read),
)
def list_menu_items(
    location_id: Annotated[UUID | None, Query()] = None,
    category_id: Annotated[UUID | None, Query()] = None,
    q: Annotated[str | None, Query(description="Search by name.")] = None,
    include_inactive: bool = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[c.MenuItem]:
    rows = [
        m
        for m in shown_menu(STATE.full_menu())
        if not m.off_menu  # #1930: the hidden item is no dish of the back office
        if category_id is None or m.category_id == category_id
    ]
    if not include_inactive:
        rows = [m for m in rows if m.is_active]
    if q:
        rows = [m for m in rows if q.lower() in m.name.lower()]
    recipes = STATE.inventory.recipes  # TM-184: a recipe saved since counts
    rows = [m.model_copy(update={"has_recipe": m.has_recipe or m.id in recipes}) for m in rows]
    return page(rows, limit, cursor)


@router.post(
    "/menu/items",
    tags=[MENU],
    status_code=201,
    summary="Create a menu item",
    description="Only name, category and price are needed.",
    **perm(P.catalog_write),
)
def create_menu_item(body: c.MenuItemCreate, idempotency_key: IdempotencyKey = None) -> c.MenuItem:
    data = body.model_dump(exclude={"location_id"})
    data["tax_rate"] = data["tax_rate"] or demo.SETTINGS.default_tax_rate
    item = c.MenuItem(id=uuid4(), version=1, **data)
    STATE.change_menu_item(item)  # remembered: listed, read, and sent to the devices
    return item


@router.get("/menu/items/{id}", tags=[MENU], summary="Read a menu item", **perm(P.catalog_read))
def get_menu_item(id: UUID, location_id: Annotated[UUID | None, Query()] = None) -> c.MenuItem:
    return find(shown_menu(STATE.full_menu()), id, "menu item")


def _refuse_off_menu(item: c.MenuItem) -> None:
    """#1930: the hidden "Fuera de menú" item belongs to the system: nobody edits or archives it."""
    if item.off_menu:
        raise ApiError(
            409,
            ErrorCode.conflict,
            "The item for dishes not on the menu cannot be changed or archived.",
            "Este producto lo usa el sistema para los platillos fuera de menú y no se puede "
            "cambiar ni archivar.",
        )


@router.patch(
    "/menu/items/{id}",
    tags=[MENU],
    summary="Update a menu item",
    description="A new `price` starts today and never changes past sales.",
    **perm(P.catalog_write),
)
def update_menu_item(id: UUID, body: c.MenuItemUpdate) -> c.MenuItem:
    """The one update the mock remembers: POS devices get the new row in their next pull."""
    if "tax_rate" in body.model_fields_set and body.tax_rate is None:
        # As the real API: a null puts the rate back to the tenant's default.
        body = body.model_copy(update={"tax_rate": demo.SETTINGS.default_tax_rate})
    before = find(STATE.full_menu(), id, "menu item")
    _refuse_off_menu(before)
    item = patched(before, body)
    ends = before.sold_out.ends_at if before.sold_out is not None else None
    now = dt.datetime.now(dt.UTC)
    shown = shown_available(before.is_available, ends, now)
    if "is_available" in body.model_fields_set:
        if item.is_available != shown or (not item.is_available and ends is not None):
            # #1244: the back office's change counts at the server's clock, as the database
            # does; #1728: its mark lasts until someone puts the dish back, and names nobody,
            # also over a mark "Por hoy" (running, or ended: the dish reads for sale, its stored
            # value is false), as app.menu_set_place.
            # TODO: #1741 let the back office choose "Por hoy" or "Hasta que lo quite" too.
            STATE.availability_clock[item.id] = now
            sold_out = None if item.is_available else c.SoldOut(since=now, ends_at=None, by=None)
            item = item.model_copy(update={"sold_out": sold_out})
        else:
            # #1728: the value it reads already: the database writes nothing, so the stored
            # mark (an ended "Por hoy" too) and its clock stay as they were.
            item = item.model_copy(
                update={"is_available": before.is_available, "sold_out": before.sold_out}
            )
    STATE.change_menu_item(item)
    return shown_menu([item])[0]  # as the API answers: read as of now


@router.delete(
    "/menu/items/{id}",
    tags=[MENU],
    status_code=204,
    summary="Archive a menu item",
    **perm(P.catalog_write),
)
def archive_menu_item(id: UUID) -> Response:
    item = find(STATE.full_menu(), id, "menu item")
    _refuse_off_menu(item)
    STATE.change_menu_item(patched(item, c.MenuItemUpdate(is_active=False)))
    return Response(status_code=204)


def _options(inputs: list[c.ModifierOptionInput]) -> list[c.ModifierOption]:
    # #1725: an option's own station ("Sale por: Barra") is one of the restaurant's stations.
    known = {s.id for s in demo.STATIONS}
    if any(o.station_id is not None and o.station_id not in known for o in inputs):
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "The catalog refuses this modifier group.",
            "Revisa los datos e intenta de nuevo.",
            details=[ErrorDetail(field="options", message="no such station")],
        )
    return [c.ModifierOption(**{**o.model_dump(), "id": o.id or uuid4()}) for o in inputs]


def _shown_group(group: c.ModifierGroup, auth: UserAuth) -> c.ModifierGroup:
    """Recipe quantities are costing data (#569, TM-555): `[]` without `costing.read`."""
    if P.costing_read in me_of(auth.credentials if auth else "").permissions:
        return group
    options = [o.model_copy(update={"ingredient_effects": []}) for o in group.options]
    return group.model_copy(update={"options": options})


@router.get(
    "/menu/modifier-groups", tags=[MENU], summary="List modifier groups", **perm(P.catalog_read)
)
def list_modifier_groups(
    auth: UserAuth,
    include_inactive: bool = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[c.ModifierGroup]:
    rows = [g for g in STATE.modifier_groups() if include_inactive or g.is_active]
    return page([_shown_group(g, auth) for g in rows], limit, cursor)


@router.post(
    "/menu/modifier-groups",
    tags=[MENU],
    status_code=201,
    summary="Create a modifier group",
    **perm(P.catalog_write),
)
def create_modifier_group(
    body: c.ModifierGroupCreate, idempotency_key: IdempotencyKey = None
) -> c.ModifierGroup:
    group = c.ModifierGroup(
        id=uuid4(),
        name=body.name,
        min_select=body.min_select,
        max_select=body.max_select,
        options=_options(body.options),
        version=1,
    )
    STATE.change_group(group)  # remembered: listed, read, and sent to the devices
    return group


@router.get(
    "/menu/modifier-groups/{id}",
    tags=[MENU],
    summary="Read a modifier group",
    **perm(P.catalog_read),
)
def get_modifier_group(id: UUID, auth: UserAuth) -> c.ModifierGroup:
    return _shown_group(find(STATE.modifier_groups(), id, "modifier group"), auth)


@router.patch(
    "/menu/modifier-groups/{id}",
    tags=[MENU],
    summary="Update a modifier group",
    **perm(P.catalog_write),
)
def update_modifier_group(id: UUID, body: c.ModifierGroupUpdate) -> c.ModifierGroup:
    group = find(STATE.modifier_groups(), id, "modifier group")
    if body.version is not None and body.version != group.version:
        raise ApiError(
            409,
            ErrorCode.version_conflict,
            f"The modifier group is at version {group.version}.",
            "Alguien más cambió este grupo mientras lo editabas.",
        )
    changes = body.model_dump(exclude_unset=True, exclude={"options", "version"})
    merged = group.model_copy(update={**changes, "version": group.version + 1})
    if body.options is not None:
        kept = {o.id for o in body.options if o.id is not None}
        left_out = [
            o.model_copy(update={"is_active": False}) for o in group.options if o.id not in kept
        ]
        merged = merged.model_copy(update={"options": [*_options(body.options), *left_out]})
    STATE.change_group(merged)
    return merged


@router.delete(
    "/menu/modifier-groups/{id}",
    tags=[MENU],
    status_code=204,
    summary="Archive a modifier group",
    **perm(P.catalog_write),
)
def archive_modifier_group(id: UUID) -> Response:
    group = find(STATE.modifier_groups(), id, "modifier group")
    in_use = any(m.is_active and id in m.modifier_group_ids for m in STATE.full_menu())
    if group.is_active and in_use:
        raise ApiError(
            409,
            ErrorCode.conflict,
            "Active menu items still use this modifier group.",
            "Este grupo todavía lo usan productos activos. Quítalo de esos productos primero.",
        )
    STATE.change_group(group.model_copy(update={"is_active": False, "version": group.version + 1}))
    return Response(status_code=204)


# Floor and stations --------------------------------------------------------------------------

FLOOR = "Floor and stations"
crud(
    router,
    "/floor/areas",
    "area",
    "areas",
    tag=FLOOR,
    resource=c.Area,
    create=c.AreaCreate,
    update=c.AreaUpdate,
    items=lambda: demo.AREAS,
    read=P.catalog_read,
    write=P.catalog_write,
    what_es="area",
    build=lambda b: c.Area(id=uuid4(), version=1, **b.model_dump()),
)
crud(
    router,
    "/floor/tables",
    "table",
    "tables",
    tag=FLOOR,
    resource=c.Table,
    create=c.TableCreate,
    update=c.TableUpdate,
    items=lambda: demo.TABLES,
    read=P.catalog_read,
    write=P.catalog_write,
    what_es="table",
    build=lambda b: c.Table(id=uuid4(), version=1, **b.model_dump()),
)
crud(
    router,
    "/stations",
    "station",
    "stations",
    tag=FLOOR,
    resource=c.Station,
    create=c.StationCreate,
    update=c.StationUpdate,
    items=STATE.stations,
    changed=STATE.keep_screen_setting,
    read=P.catalog_read,
    write=P.catalog_write,
    what_es="station",
    build=lambda b: c.Station(id=uuid4(), version=1, **b.model_dump()),
    # TM-2116: "Recibe en pantalla" is a station setting; as the real API, only `catalog.write`.
    guard=_may_write_categories,
)
