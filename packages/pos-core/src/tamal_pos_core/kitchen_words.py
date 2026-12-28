"""#1838 (proposed, recommended default "nota-en-cortesia", waiter loop r55): the kitchen's words
of an unsent line change in place.

Don Chuy makes the birthday flan a courtesy with a manager's PIN, then writes "Con una vela". A
manager's proof of a discount signs the line's id, so a new version of the line (`replaces_line_id`)
would carry a discount no proof stands behind. Since contract v0.206.0 the note, the allergy marks,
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
The server keeps the clock of the words a line was sent with (`OrderLine.sent_words_at`,
`sent_words`); a sent line whose words have another clock raises `sync_conflict`
(`changed_after_send`): a change in place crossed the send and the kitchen has other words. The
tablet makes the change in place only for an unsent line with a discount
(`apps/app/src/local/orderDocs.ts`, `replaceLine`).
"""

import datetime as dt
from collections.abc import Sequence

from tamal_contracts.pos import LineModifier, Order, OrderLine

KITCHEN_FIELDS = ("note", "allergy", "seat", "modifiers")
"""The fields of a line under `changed_at.note`."""


def priced_options(modifiers: Sequence[LineModifier]) -> list[tuple[str, int, int]]:
    """The options that cost something, in one order: option, amount and how many times."""
    # TODO: #1863 an option's name is not compared, so one renamed at the same price passes.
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


def words_clock(line: OrderLine, born: dt.datetime | None = None) -> dt.datetime:
    """The clock of a version's words: its `changed_at.note`, or, never changed, the line's
    birth (`born`: the server's `created_at`, which a copy two tablets wrote at their own
    instants shares; the version's own by default)."""
    return line.changed_at.note or born or line.created_at


def sent_words(
    old: OrderLine, new: OrderLine, merged: dt.datetime, born: dt.datetime
) -> dt.datetime | None:
    """`sent_words_at` of two versions of a line born at `born` (the server's `created_at`)
    whose words now have the clock `merged`: the earliest clock of the words any version that
    sent the line had (each sender's ticket went to the station), kept only when it is not
    `merged` (null: every send had the words it has, or unsent). A version with none was sent
    with its own words (`words_clock`; no device changes a sent line in place). The words'
    clock only grows (`merge._merge_line`: never below the birth), so the earliest one stays
    whatever arrives later: a push claiming an earlier send never clears it, nor does a value a
    device writes in `sent_words_at` (it can only add one, which a person then looks at).
    TODO: #1864 two versions with the same clock and other words (a broken client) leave no
    trace: the tie gives one of them and nothing is flagged."""
    # A version's own words count too, so a `sent_words_at` a device writes can only add a
    # conflict, never hide one (review round 8).
    received = [
        min(v.sent_words_at or words_clock(v, born), words_clock(v, born))
        for v in (old, new)
        if v.sent_at is not None
    ]
    if not received or min(received) == merged:
        return None
    return min(received)


def changed_after_send(order: Order) -> bool:
    """A line that counts has other words than the ones it was sent with: a change in place
    crossed the send (one tablet sent, another, offline, wrote the note before or after it). The
    kitchen has other words, so a person looks (`sync_conflict`). Compares the line's own clock
    with the one it was sent with (`sent_words_at`, set by the merge only when they differ),
    never two tablets' clocks."""
    return any(
        line.void is None
        and line.superseded_by is None
        and line.sent_words_at is not None
        and words_clock(line) != line.sent_words_at
        for line in order.lines
    )
