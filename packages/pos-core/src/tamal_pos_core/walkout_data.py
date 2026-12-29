"""#1994 (proposed, "fuga-gerente"): what a `walked_out` event says it was allowed for, read the
one way the proof (`identity`, `pin.walkout_authorization_message`) and the walkout rule
(`walkout`) both read it. Pure, no other pos-core module (identity imports it)."""

from tamal_contracts.pos import OrderEvent, OrderEventKind

WALKOUT_AMOUNT = "amount"
"""The key of a `walked_out` event's `data` with what the bill owed on the device."""


# TODO: #2012: cap the amount at the money limit, as the TS twin reads it (above 2^53, `8000.0`).
def walkout_seen(event: OrderEvent) -> int | None:
    """The amount a `walked_out` event's manager allowed (`data.amount`): whole centavos above
    0. None: not a walkout, or no such number (missing, a text, a fraction, true or false)."""
    if event.kind is not OrderEventKind.walked_out:
        return None
    seen = event.data.get(WALKOUT_AMOUNT)
    if type(seen) is not int or seen <= 0:
        return None
    return seen
