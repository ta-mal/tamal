"""#1838 (proposed, recommended default "nota-en-cortesia", waiter loop r55): the kitchen's words
of an unsent line change in place.

Don Chuy makes the birthday flan a courtesy with a manager's PIN, then writes "Con una vela". A
manager's proof of a discount signs the line's id, so a new version of the line (`replaces_line_id`)
would carry a discount no proof stands behind. Since contract v0.198.0 the note, the allergy marks,
the seat and the options that cost nothing are one fact of the line itself (`kitchen` below), with
its own clock (`changed_at.note`): the later change wins, all four together, fact by fact like the
check, the discount and the hold (`merge._LINE_FACTS`). The discount never leaves the id its proof
signs, so a removal, a void or a send on another tablet merges with the change like any two facts
of one line, in any order of arrival.

What the line charges stays as created: its dish, count, price and IVA are not facts with a clock
(the merge keeps the server's and `changes_money_facts` raises `totals_mismatch`), and neither are
the options that cost something: `kitchen_modifiers` keeps the stored ones whatever a push says, so
a priced change made in place is never taken (and raises `totals_mismatch`, its gross differs). A
free option added in place is checked against the menu (`prices.rung_off_menu`, `price_changed`).
A change clocked after the line was sent raises `sync_conflict` (`changed_after_send`): the kitchen
has the words of before. The tablet makes the change in place only for an unsent line with a
discount (`apps/app/src/local/orderDocs.ts`, `replaceLine`).
"""

from collections.abc import Sequence

from tamal_contracts.pos import LineModifier, Order

KITCHEN_FIELDS = ("note", "allergy", "seat", "modifiers")
"""The fields of a line under `changed_at.note`."""


def priced_options(modifiers: Sequence[LineModifier]) -> list[tuple[str, int, int]]:
    """The options that cost something, in one order: option, amount and how many times."""
    return sorted((str(m.option_id), m.price_delta, m.qty) for m in modifiers if m.price_delta != 0)


def kitchen_modifiers(
    stored: Sequence[LineModifier], written: Sequence[LineModifier]
) -> list[LineModifier]:
    """The options of a line after a change in place: `written` (the side that wrote the fact
    last) when it keeps the stored options that cost something, else the stored ones that cost
    something and the free ones of `written`. The answer depends only on what the line charged
    when the server first held it and on the latest change, so any order of arrival ends the
    same."""
    if priced_options(written) == priced_options(stored):
        return list(written)
    return [
        *(m for m in stored if m.price_delta != 0),
        *(m for m in written if m.price_delta == 0),
    ]


def changed_after_send(order: Order) -> bool:
    """A line that counts was changed in place (`changed_at.note`) after it was sent: two
    tablets crossed (one sent, the other, offline, wrote the note). The kitchen has the earlier
    words, so a person looks (`sync_conflict`). Read from the merged order."""
    return any(
        line.void is None
        and line.superseded_by is None
        and line.sent_at is not None
        and line.changed_at.note is not None
        and line.changed_at.note > line.sent_at
        for line in order.lines
    )
