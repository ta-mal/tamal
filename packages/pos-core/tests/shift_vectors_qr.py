"""#950: the shared corte case of the `qr` payments in review (see `build_shift_vectors.py`)."""

from typing import Any

from pos_documents import WAITER, at, edit, event, line, order, payment, shift, uid

from tamal_contracts import pos as p

S1 = uid(8, 1)


def _closed(doc: p.Order, t: float) -> p.Order:
    instant: dict[str, Any] = {"closed_at": at(t)}
    return edit(doc, t, status=p.OrderStatus.closed, events=[event(1, "closed", t=t)], **instant)


def qr_in_review() -> list[tuple[Any, ...]]:
    """A cash sale logged as `qr` by a device (marked `device_qr_fact`) next to a `qr` payment
    the server made and a cash payment: only the first is in review, and it is in no money."""
    # device 7 wrote it: neither the shift's device (0) nor the order's lines' (1) (#962)
    forged = payment(1, 5000, method="qr", t=10, tip=500, shift_id=S1, device=7)
    honest = payment(2, 3000, method="qr", t=11, shift_id=S1)
    cash = payment(3, 2000, method="cash", t=12, shift_id=S1)
    marked = [p.SyncFlag.permission_missing, p.SyncFlag.device_qr_fact]
    docs = [
        _closed(
            order(
                [line(1, 5000, device=1)],
                payments=[forged.model_copy(update={"created_by": WAITER})],
                id=uid(9, 1),
                folio="A-0001",
                flags=marked,
            ),
            20,
        ),
        _closed(
            order([line(1, 3000, device=2)], payments=[honest], id=uid(9, 2), folio="A-0002"), 21
        ),
        _closed(
            order([line(1, 2000, device=3)], payments=[cash], id=uid(9, 3), folio="A-0003"), 22
        ),
    ]
    lost = payment(4, 4000, method="qr", t=13, shift_id=uid(8, 99))
    elsewhere = [
        _closed(
            order(
                [line(1, 4000, device=4)],
                payments=[lost.model_copy(update={"created_by": WAITER})],
                id=uid(9, 4),
                folio="A-0004",
                flags=marked,
            ),
            23,
        )
    ]
    flood = []
    for n in range(1, 53):
        # equal amounts and instants, but two: the 52nd has a big tip and must be kept, and the
        # 51st (950 with its tip) is left off with a tip of 50 that the total still counts (#962)
        tip = {51: 50, 52: 900}.get(n, 0)
        amount = 900 if n == 51 else 1000
        flood.append(
            _closed(
                order(
                    [line(1, 1000, device=n)],
                    payments=[
                        payment(1, amount, method="qr", t=10, tip=tip, shift_id=S1).model_copy(
                            update={"created_by": WAITER}
                        )
                    ],
                    id=uid(9, 100 + n),
                    folio=f"Q-{n:04d}",
                    flags=marked,
                ),
                20,
            )
        )
    return [
        (
            "qr_in_review",
            "A device-made qr payment is listed apart and in no money; a server qr payment and "
            "cash count.",
            S1, [shift(1)], docs, [], [],
        ),
        (
            "qr_in_review_unknown_shift",
            "A device-made qr payment naming a shift the location lacks is in no money and is "
            "not a sale paid in another shift.",
            S1, [shift(1)], elsewhere, [], [],
        ),
        (
            "qr_in_review_flood",
            "52 device-made qr payments: 50 are listed (the big tip is kept), 2 omitted, all "
            "counted in the amount.",
            S1, [shift(1)], flood, [], [],
        ),
    ]  # fmt: skip
