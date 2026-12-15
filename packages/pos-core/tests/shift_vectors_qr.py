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
    forged = payment(1, 5000, method="qr", t=10, tip=500, shift_id=S1)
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
    return [
        (
            "qr_in_review",
            "A device-made qr payment is listed apart and in no money; a server qr payment and "
            "cash count.",
            S1, [shift(1)], docs, [], [],
        )
    ]  # fmt: skip
