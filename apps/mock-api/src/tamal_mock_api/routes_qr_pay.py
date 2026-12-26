"""#870: the guest's side of pay at the table (contract section 9), answered with the demo
restaurant, and what the mock remembers of it.

The mock has no payment provider. A checkout stays `open` until its hold ends or a developer
plays the provider with the hidden `POST /mock/qr-checkouts/{id}/{outcome}` (not in the
contract): `captured` writes the payment into the order as the server would (contract section
5.10), so a tablet sees "Pagado por QR" in its next pull. No rate limits here.
"""

import base64
import datetime as dt
import hashlib
import hmac
import secrets
from dataclasses import dataclass
from typing import Annotated
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from fastapi import APIRouter, Depends, Header, Response
from fastapi.security import APIKeyHeader

from tamal_contracts import pos as p
from tamal_contracts.common import ErrorCode, ErrorDetail
from tamal_contracts.money import BIG_TIP_PCT, compute_order, counts, tip_suggestions
from tamal_contracts.qr_pay import (
    CHECKOUT_STARTS_WINDOW,
    GUEST_PAGE,
    MAX_CHECKOUT_STARTS,
    PAY_LINK_HEADER,
    PAY_LINK_PAGE,
    PAY_LINK_TTL,
    RECEIPT_KEY_HEADER,
    TABLE_TOKEN_HEADER,
    CheckPayLink,
    GuestBill,
    GuestBillLine,
    GuestBillState,
    GuestCheck,
    GuestCheckout,
    GuestCheckoutStart,
    GuestCheckoutStarted,
    GuestPayBlock,
    GuestReceipt,
    GuestTipOption,
    QrCheckoutEndedData,
    QrCheckoutOutcome,
    QrCheckoutStartedData,
    QrCheckoutState,
    TablePayToken,
)
from tamal_contracts.sync import PushRequest, as_json
from tamal_mock_api import demo
from tamal_mock_api.kit import ApiError, IdempotencyKey, not_found
from tamal_mock_api.state import QR_ACTOR, QR_DEVICE, STATE
from tamal_pos_core import UNCHECKED
from tamal_pos_core.credit import net_dues

table_token = APIKeyHeader(
    name=TABLE_TOKEN_HEADER,
    scheme_name="tableToken",
    auto_error=False,
    description="The table's token, from the QR's URL fragment. Never in a path or a query. "
    "An unknown, rotated, revoked or malformed token gets one same `401`.",
)
TableTokenAuth = Annotated[str | None, Depends(table_token)]
pay_link = APIKeyHeader(
    name=PAY_LINK_HEADER,
    scheme_name="payLink",
    auto_error=False,
    description="The one-time pay link's token, from the pre-check QR's URL fragment, sent "
    "instead of the table's token. It reads and pays only its own check, once. An unknown, "
    "expired, spent or malformed one gets the same `401` as a bad table token.",
)
PayLinkAuth = Annotated[str | None, Depends(pay_link)]
guest = APIRouter(prefix="/v1/guest", tags=["Pay at the table"])
mock = APIRouter(prefix="/mock", include_in_schema=False)

_ACTIVE = frozenset({QrCheckoutState.open, QrCheckoutState.authorized, QrCheckoutState.capturing})


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _demo_token(name: str) -> str:
    return base64.urlsafe_b64encode(hashlib.sha256(name.encode()).digest()[:16]).decode()[:22]


@dataclass(slots=True)
class _Checkout:
    view: GuestCheckout
    table_id: UUID
    order_id: UUID
    payment_id: UUID
    receipt_key: str
    link: "_Link | None" = None  # the pay link it was started with (TM-905)


@dataclass(slots=True)
class _Link:
    """A one-time pay link (TM-905). Tied to one restaurant, location, order and check; the
    mock keeps its hash only, as the real server must."""

    tenant_id: UUID
    location_id: UUID
    table_id: UUID
    order_id: UUID
    check_id: UUID
    expires_at: dt.datetime
    token_hash: str
    spent: bool = False
    paid: bool = False  # a checkout on it was captured: spent for good, nothing gives it back


class _QrMemory:
    def __init__(self) -> None:
        self.links: dict[str, _Link] = {}  # token hash -> link
        self.link_of: dict[UUID, str] = {}  # check -> its one live link's hash
        self.tables: dict[str, UUID] = {}  # token hash -> table
        self.issued: dict[UUID, tuple[str, dt.datetime]] = {}  # table -> (token hash, when)
        self.checkouts: dict[UUID, _Checkout] = {}
        self.starts: dict[UUID, list[dt.datetime]] = {}  # check -> when each start was
        self.replays: dict[tuple[str, str], tuple[str, GuestCheckoutStarted]] = {}
        self.outbox: dict[UUID, tuple[int, dt.datetime]] = {}  # device -> (waiting, pulled at)

    def issue(self, table_id: UUID, token: str | None = None) -> TablePayToken:
        """A new token for the table; its earlier one dies at once."""
        self.revoke(table_id)
        token = token or secrets.token_urlsafe(16)
        now = _now()
        self.tables[_hash(token)] = table_id
        self.issued[table_id] = (_hash(token), now)
        return TablePayToken(table_id=table_id, token=token, url=GUEST_PAGE + token, created_at=now)

    def issue_link(self, order: p.Order, check_id: UUID, amount: int) -> CheckPayLink:
        """A new link for the check; its earlier one dies at once (one live link per check),
        unless that one already started a checkout: it then keeps reading that checkout (so the
        guest's page and receipt do not vanish) until it expires, and starts no other."""
        assert order.table_id is not None
        old = self.link_of.pop(check_id, None)
        if old is not None and not self.links[old].spent:
            self.links.pop(old, None)
        token = secrets.token_urlsafe(16)
        now = _now()
        link = _Link(
            demo.TENANT.id,
            order.location_id,
            order.table_id,
            order.id,
            check_id,
            now + PAY_LINK_TTL,
            _hash(token),
        )
        self.links[_hash(token)] = link
        self.link_of[check_id] = _hash(token)
        return CheckPayLink(
            order_id=order.id,
            check_id=check_id,
            url=PAY_LINK_PAGE + token,
            amount=amount,
            created_at=now,
            expires_at=link.expires_at,
        )

    def revoke(self, table_id: UUID) -> None:
        old = self.issued.pop(table_id, None)
        if old is not None:
            self.tables.pop(old[0], None)


QR = _QrMemory()
DEMO_TABLE_TOKEN = _demo_token("demo-open-table")
"""The token of the table the demo's open order is on."""
EMPTY_TABLE_TOKEN = _demo_token("demo-empty-table")
assert demo.OPEN_ORDER.table_id is not None
QR.issue(demo.OPEN_ORDER.table_id, DEMO_TABLE_TOKEN)
QR.issue(next(t.id for t in demo.TABLES if t.id != demo.OPEN_ORDER.table_id), EMPTY_TABLE_TOKEN)


def note_outbox(device_id: UUID, waiting: int | None) -> None:
    """What a pull said of the device's outbox (contract section 9, the freshness gate)."""
    if waiting is not None:
        QR.outbox[device_id] = (waiting, _now())


def _fresh(now: dt.datetime) -> bool:
    """The mock's gate: no device seen in the window last said it had something waiting. (The
    real gate also asks every such device to have pulled within `qr_pay_fresh_seconds`.)"""
    window = dt.timedelta(seconds=STATE.pos_settings().qr_pay_device_window_seconds)
    return not any(n > 0 and now - at <= window for n, at in QR.outbox.values())


def _refused(status: int, code: ErrorCode, message: str, message_es: str) -> ApiError:
    return ApiError(status, code, message, message_es)


def _table_of(token: str | None) -> UUID:
    table = QR.tables.get(_hash(token)) if token else None
    if table is None:
        raise _refused(
            401,
            ErrorCode.table_token_invalid,
            "unknown table token",
            "Este código ya no es válido.",
        )
    return table


def _credential(token: str | None, link_token: str | None) -> tuple[UUID, _Link | None]:
    """The table a guest's credential opens, and its pay link when it is one. Exactly one
    credential: a table token or a pay link (never both). A link that is unknown, expired or
    for another place gets the table token's one same `401`; a spent link still reads (the
    page follows its checkout), and refuses only a new start."""
    if token and link_token:
        return _table_of(None), None
    if link_token is None:
        return _table_of(token), None
    link = QR.links.get(_hash(link_token))
    if (
        link is None
        or link.expires_at <= _now()
        or link.tenant_id != demo.TENANT.id
        or link.location_id != demo.LOC
    ):
        return _table_of(None), None
    return link.table_id, link


def _open_order(table_id: UUID) -> p.Order | None:
    here = [o for o in STATE.open_orders() if o.table_id == table_id]
    return max(here, key=lambda o: (o.opened_at, o.id), default=None)


def _order_for(table_id: UUID, link: _Link | None) -> p.Order | None:
    """The order a credential reads: a pay link finds its own order by id (open, here), never
    the latest one on the table; a table token finds the table's latest open order."""
    if link is None:
        return _open_order(table_id)
    held = STATE.orders.get(link.order_id)
    order = held[1] if held is not None else None
    if order is None or order.status is not p.OrderStatus.open:
        return None
    # Open, and of the link's own location (the mock holds one restaurant; the real server looks
    # the order up inside the link's restaurant and location, never by id alone).
    return order if order.location_id == link.location_id else None


def _event_id(checkout_id: UUID, what: str) -> UUID:
    return uuid5(NAMESPACE_URL, f"tamal:qr-checkout:{checkout_id}:{what}")


def server_write(
    order: p.Order,
    events: tuple[p.OrderEvent, ...] = (),
    payments: tuple[p.Payment, ...] = (),
) -> p.Order:
    """Merge facts the server made into the stored order, as a push of the system device with
    no proof checks and the system actor among the staff (contract section 5.10). A payment or
    event the order already has is sent as it is: facts merge by id."""
    now = _now()
    known = {x.id for x in order.events}
    mine = {x.id: x for x in payments}
    draft = order.model_copy(
        update={
            "events": [*order.events, *(e for e in events if e.id not in known)],
            "payments": [mine.pop(x.id, x) for x in order.payments] + list(mine.values()),
            "updated_at": max(order.updated_at, now),
        }
    )
    request = PushRequest(
        device_id=QR_DEVICE,
        location_id=demo.LOC,
        sent_at=now,
        orders=as_json([compute_order(draft)]),
    )
    STATE.push(
        request,
        received_at=now,
        device_id=QR_DEVICE,
        proof_keys=UNCHECKED,
        check_prices=False,
    )
    return STATE.orders[order.id][1]


def _event(
    checkout_id: UUID, what: str, kind: p.OrderEventKind, data: dict[str, object]
) -> p.OrderEvent:
    return p.OrderEvent.model_validate(
        {
            "id": str(_event_id(checkout_id, what)),
            "kind": kind.value,
            "at": _now().isoformat(),
            "by": str(QR_ACTOR),
            "device_id": str(QR_DEVICE),
            "data": data,
        }
    )


def _end(record: _Checkout, outcome: QrCheckoutOutcome, payment: p.Payment | None = None) -> None:
    order = STATE.orders[record.order_id][1]
    data = QrCheckoutEndedData(checkout_id=record.view.id, outcome=outcome)
    ended = _event(
        record.view.id, "ended", p.OrderEventKind.qr_checkout_ended, data.model_dump(mode="json")
    )
    server_write(order, (ended,), (payment,) if payment else ())
    link = record.link
    if link is not None and outcome is QrCheckoutOutcome.captured:
        # Paid, even late (after the link was given back and another checkout started on it):
        # the link is spent for good, whatever its other checkouts do later.
        link.paid = link.spent = True
    elif link is not None and not link.paid and QR.link_of.get(link.check_id) == link.token_hash:
        # A checkout that ended with no payment (declined, expired, cancelled) gives the printed
        # QR back, if it is still the check's live link and no checkout on it was ever paid:
        # "one-time" is one payment, not one try (decided by ERMO 2026-12-17).
        link.spent = False


def _expire_holds(now: dt.datetime) -> None:
    for record in QR.checkouts.values():
        if record.view.state in _ACTIVE and record.view.hold_until <= now:
            _end(record, QrCheckoutOutcome.expired)
            record.view = record.view.model_copy(
                update={"state": QrCheckoutState.expired, "checkout_url": None}
            )


def _active(check_id: UUID, now: dt.datetime) -> _Checkout | None:
    for record in QR.checkouts.values():
        view = record.view
        if view.check_id == check_id and view.state in _ACTIVE and view.hold_until > now:
            return record
    return None


def _starts(check_id: UUID, now: dt.datetime) -> int:
    return sum(1 for at in QR.starts.get(check_id, []) if now - at < CHECKOUT_STARTS_WINDOW)


def _max_tip(check: p.Check) -> int:
    return max(check.totals.total * BIG_TIP_PCT // 100 - check.totals.tip, 0)


def _block(check: p.Check, owed: int, fresh: bool, now: dt.datetime) -> GuestPayBlock | None:
    """`owed` is what the check still owes after the table's credit (#1058, `net_dues`)."""
    if not STATE.qr_pay_enabled:
        return GuestPayBlock.disabled
    if not fresh:
        return GuestPayBlock.stale
    if owed <= 0:
        return GuestPayBlock.nothing_due
    if _active(check.id, now) is not None:
        return GuestPayBlock.checkout_active
    if _starts(check.id, now) >= MAX_CHECKOUT_STARTS:
        return GuestPayBlock.too_many_checkouts
    return None


def _guest_check(check: p.Check, owed: int, fresh: bool, now: dt.datetime) -> GuestCheck:
    t = check.totals
    most = _max_tip(check)
    presets = STATE.pos_settings().tip_presets_pct
    tips = tip_suggestions(t.total, presets)
    why = _block(check, owed, fresh, now)
    active = _active(check.id, now)
    return GuestCheck(
        id=check.id,
        seq=check.seq,
        label=check.label,
        subtotal=t.subtotal,
        discount=t.discount,
        tax=t.tax,
        total=t.total,
        paid=t.paid,
        due=owed,
        tip_options=[
            GuestTipOption(pct=pct, amount=tip)
            for pct, tip in zip(presets, tips, strict=True)
            if tip <= most
        ],
        max_tip=most,
        can_pay=why is None,
        cannot_pay=why,
        checkout_active_until=active.view.hold_until
        if why is GuestPayBlock.checkout_active and active
        else None,
    )


def _table_label(table_id: UUID, order: p.Order | None) -> str:
    known = {t.id: t.label for t in demo.TABLES}
    return known.get(table_id) or (order.table_label if order and order.table_label else "Mesa")


def _is_shared(order: p.Order, line: p.OrderLine) -> bool:
    """#1289: in a split by seat a dish with no seat belongs to every check of the split."""
    # TODO: #1369 the guest bill has no field for a check's part of the shared dishes.
    if line.share_check_ids and order.split_mode is not p.SplitMode.equal:
        return False  # #1618: shared by some checks only (`_on_check`)
    return order.split_mode is p.SplitMode.by_seat and line.seat is None


def _on_check(order: p.Order, line: p.OrderLine, check_id: UUID) -> bool:
    """The line is on this check: its own, or one of the checks that share it (#1618)."""
    if line.share_check_ids and order.split_mode is not p.SplitMode.equal:
        return check_id in line.share_check_ids
    return line.check_id == check_id


def guest_bill(table_id: UUID, now: dt.datetime, link: _Link | None = None) -> GuestBill:
    order = _order_for(table_id, link)  # a closed or gone order: the page says "Gracias"
    head = {
        "restaurant_name": demo.TENANT.name,
        "location_name": STATE.location[1].name,
        "table_label": _table_label(table_id, order),
        "fresh": _fresh(now),
        "as_of": now,
    }
    if order is None:
        return GuestBill(state=GuestBillState.none, **head)  # type: ignore[arg-type]
    equal = order.split_mode is p.SplitMode.equal
    owed = net_dues(order.checks)
    only = link.check_id if link is not None else None
    mine = next((c for c in order.checks if c.id == only), None)
    if only is not None and (mine is None or not mine.in_split):
        return GuestBill(state=GuestBillState.none, **head)  # type: ignore[arg-type]
    t = mine.totals if mine is not None else order.totals
    return GuestBill(
        state=GuestBillState.open,
        lines=[
            GuestBillLine(
                name=line.name,
                qty=line.qty,
                modifiers=[m.name for m in line.modifiers],
                # A dish some checks share (#1618) has no one check: null, like a shared one.
                check_id=None
                if equal or _is_shared(order, line) or line.share_check_ids
                else line.check_id,
                discount=line.amounts.discount,
                amount=line.amounts.net,
            )
            for line in order.lines
            if counts(line)
            and (only is None or equal or _is_shared(order, line) or _on_check(order, line, only))
        ],
        subtotal=t.subtotal,
        discount=t.discount,
        tax=t.tax,
        total=t.total,
        paid=t.paid,
        due=owed[mine.id] if mine is not None else t.due,  # a link: what that check owes (#1058)
        checks=[
            _guest_check(c, owed[c.id], bool(head["fresh"]), now)
            for c in order.checks
            if c.in_split and (only is None or c.id == only)
        ],
        **head,  # type: ignore[arg-type]
    )


@guest.get("/bill", summary="The table's open bill, as the guest may see it")
def get_guest_bill(token: TableTokenAuth, link_token: PayLinkAuth) -> GuestBill:
    """Read from the server's merged copy; poll it every `poll_seconds` while the page is open.
    No staff names, notes, voided lines, device ids, or other payers' methods and references.
    After the order closes the table shows nothing (`state: none`). With a pay link
    (`Tamal-Pay-Link`, TM-905) the bill is that one check's: its lines, its totals, no other
    check of the table."""
    table, link = _credential(token, link_token)
    now = _now()
    _expire_holds(now)
    return guest_bill(table, now, link)


_BLOCKED = {
    GuestPayBlock.disabled: (
        ErrorCode.qr_pay_disabled,
        "Esta mesa no acepta pago con QR. Pide la cuenta a tu mesero.",
    ),
    GuestPayBlock.stale: (
        ErrorCode.bill_stale,
        "Tu mesero tiene cambios sin enviar. Pide la cuenta a tu mesero.",
    ),
    GuestPayBlock.nothing_due: (ErrorCode.nothing_due, "Esta cuenta ya está pagada."),
    GuestPayBlock.checkout_active: (
        ErrorCode.checkout_active,
        "Alguien de tu mesa ya está pagando esta cuenta.",
    ),
    GuestPayBlock.too_many_checkouts: (ErrorCode.too_many_checkouts, "Pide la cuenta a tu mesero."),
}


@guest.post("/checkouts", summary="Start paying one check", status_code=201)
def start_guest_checkout(
    body: GuestCheckoutStart,
    token: TableTokenAuth,
    link_token: PayLinkAuth,
    response: Response,
    idempotency_key: IdempotencyKey = None,
) -> GuestCheckoutStarted:
    """Charges the check's `due` on the server's copy, plus the guest's `tip` (at most the
    check's `max_tip`). Answers the provider's hosted page and the `receipt_key` that alone
    reads the receipt later (`Cache-Control: no-store`). `409`: `checkout_active`,
    `bill_stale`, `nothing_due`, `qr_pay_disabled` or `too_many_checkouts`. Send a new random
    `Idempotency-Key` per attempt: a retry with it gets the same checkout. With a pay link
    (`Tamal-Pay-Link`, TM-905) only the link's own check may be paid, and starting a checkout
    spends the link: a second ask under another key gets the one same `401`."""
    table, link = _credential(token, link_token)
    credential = token or link_token
    assert credential is not None
    response.headers["Cache-Control"] = "no-store"
    replay_key = (_hash(credential), idempotency_key) if idempotency_key else None
    if replay_key and replay_key in QR.replays:
        sent, answer = QR.replays[replay_key]
        if sent != body.model_dump_json():
            raise _refused(409, ErrorCode.idempotency_conflict, "key reused", "Intenta de nuevo.")
        return answer
    now = _now()
    _expire_holds(now)  # first: a hold that ran out gives the link back before it is asked
    if link is not None:
        if link.spent:
            _table_of(None)  # the one same 401
        if body.check_id != link.check_id:
            raise not_found("check")
    order = _order_for(table, link)
    check = (
        next((c for c in order.checks if c.id == body.check_id and c.in_split), None)
        if order
        else None
    )
    if order is None or check is None:
        raise not_found("check")
    owed = net_dues(order.checks)[check.id]
    why = _block(check, owed, _fresh(now), now)
    if why is not None:
        code, words = _BLOCKED[why]
        raise _refused(409, code, why.value, words)
    if body.tip > _max_tip(check):
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "tip over max_tip",
            "La propina es mayor de lo permitido.",
            details=[ErrorDetail(field="tip", message=f"at most {_max_tip(check)}")],
        )
    checkout_id = uuid4()
    # What the check still owes after the credit of a dropped check (#1058, proposed).
    # TODO: #1058 the real route (#868 epic, Arturo) must charge `net_dues` too, not `totals.due`.
    # TODO: #1061 the real route also: (1) computes the net and creates the checkout in one
    # transaction with the order locked; (2) leaves payments flagged `identity_unverified` out of
    # the credit; (3) handles a leftover under the payment provider's minimum charge; (4) needs a
    # `GuestCheck` field that explains the credit to the guest page.
    hold = now + dt.timedelta(seconds=STATE.pos_settings().qr_pay_hold_seconds)
    view = GuestCheckout(
        id=checkout_id,
        check_id=check.id,
        state=QrCheckoutState.open,
        amount=owed,
        tip=body.tip,
        hold_until=hold,
        checkout_url=f"https://checkout.stripe.com/c/pay/cs_mock_{checkout_id.hex}",
        receipt=None,
    )
    record = _Checkout(view, table, order.id, uuid4(), secrets.token_urlsafe(16), link)
    QR.checkouts[checkout_id] = record
    if link is not None:
        # TODO: #905 the real route spends the link in the same transaction that creates the
        # checkout (two phones scanning one printed QR must start one checkout), and compares
        # the token hash in constant time. A checkout that ends unpaid gives the link back in
        # the same transaction that ends it, but never once any checkout on the link was
        # captured, even late: a paid link never comes back (store a `paid` mark, not only
        # `spent`).
        link.spent = True
    QR.starts.setdefault(check.id, []).append(now)
    data = QrCheckoutStartedData(
        checkout_id=checkout_id,
        check_id=check.id,
        amount=view.amount,
        tip=view.tip,
        hold_until=hold,
    )
    started = _event(
        checkout_id, "started", p.OrderEventKind.qr_checkout_started, data.model_dump(mode="json")
    )
    server_write(order, (started,))
    answer = GuestCheckoutStarted(checkout=view, receipt_key=record.receipt_key)
    if replay_key:
        QR.replays[replay_key] = (body.model_dump_json(), answer)
    return answer


@guest.get("/checkouts/{id}", summary="The guest's own checkout and receipt")
def get_guest_checkout(
    id: UUID,
    token: TableTokenAuth,
    link_token: PayLinkAuth,
    receipt_key: Annotated[
        str,
        Header(alias=RECEIPT_KEY_HEADER, description="The `receipt_key` the start answered."),
    ],
) -> GuestCheckout:
    """Only for the table's token together with the checkout's `receipt_key`; anything else is
    `404`. The real server also asks the provider when the state is not final."""
    table, link = _credential(token, link_token)
    _expire_holds(_now())
    record = QR.checkouts.get(id)
    if (
        record is None
        or record.table_id != table
        or (link is not None and record.view.check_id != link.check_id)
        or not hmac.compare_digest(record.receipt_key.encode(), receipt_key.encode())
    ):
        raise not_found("checkout")
    return record.view


def _code() -> str:
    """Random, per checkout: it names the checkout and proves nothing."""
    return base64.b32encode(secrets.token_bytes(5)).decode()[:6]


def _reference(checkout_id: UUID) -> str:
    """A provider payment id with no digits, so the reference rules mask nothing."""
    return "pi_mock_" + "".join(chr(ord("a") + int(c, 16)) for c in checkout_id.hex[:20])


def _shift_now() -> UUID:
    """The location's latest open shift; with none open, its latest opened one."""
    shifts = STATE.open_shifts() or [s for _, s in STATE.shifts.values()]
    return max(shifts, key=lambda s: s.opened_at).id


@mock.post("/qr-checkouts/{id}/{outcome}")
def settle_qr_checkout(id: UUID, outcome: QrCheckoutOutcome) -> GuestCheckout:
    """Plays the provider. `captured` writes the payment whatever the checkout's state (money
    that moved is never dropped); a repeat writes the same facts again, which merge by id."""
    record = QR.checkouts.get(id)
    if record is None:
        raise not_found("checkout")
    view = record.view
    if outcome is not QrCheckoutOutcome.captured:
        if view.state in _ACTIVE:
            _end(record, outcome)
            record.view = view.model_copy(
                update={"state": QrCheckoutState(outcome.value), "checkout_url": None}
            )
        return record.view
    now = _now()
    payment = p.Payment(
        id=record.payment_id,
        check_id=view.check_id,
        shift_id=_shift_now(),
        method=p.PaymentMethod.qr,
        amount=view.amount,
        tip=view.tip,
        reference=_reference(view.id),
        created_at=now,
        created_by=QR_ACTOR,
        device_id=QR_DEVICE,
    )
    order = STATE.orders[record.order_id][1]
    stored = next((x for x in order.payments if x.id == payment.id), None)
    _end(record, QrCheckoutOutcome.captured, stored or payment)
    if view.state is not QrCheckoutState.captured:
        receipt = GuestReceipt(
            code=_code(),
            paid_at=now,
            amount=view.amount,
            tip=view.tip,
            restaurant_name=demo.TENANT.name,
            table_label=_table_label(record.table_id, order),
        )
        record.view = view.model_copy(
            update={"state": QrCheckoutState.captured, "checkout_url": None, "receipt": receipt}
        )
    return record.view
