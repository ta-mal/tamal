"""TM-161: the cursor a device echoes back, and when a pull must answer `reset_required`."""

from uuid import UUID

import pytest

from mermia_api.pos.sync_read import cursor_position, decode_cursor, encode_cursor

HERE = UUID("019a0000-0000-7000-8000-0000000000a1")
THERE = UUID("019a0000-0000-7000-8000-0000000000a2")


@pytest.mark.parametrize("seq", [0, 1, 42, 9_223_372_036_854_775_807])
def test_a_cursor_reads_back_as_the_number_it_holds(seq: int) -> None:
    assert decode_cursor(HERE, encode_cursor(HERE, seq)) == seq


def test_a_cursor_is_bound_to_its_location() -> None:
    """Two locations created in the same millisecond share the first half of their ids."""
    assert encode_cursor(HERE, 7) != encode_cursor(THERE, 7)
    assert decode_cursor(THERE, encode_cursor(HERE, 7)) is None


@pytest.mark.parametrize(
    "cursor",
    [
        "",
        "7",
        "garbage",
        "c1.7",
        "c1.-1.x",
        "c2.7.00000000",
        "c1.07.{tag}",
        "c1.+7.{tag}",
        "c1. 7.{tag}",
        "c1.7.{tag}.",
        "c1.99999999999999999999.{tag}",
        "c1.٣.{tag}",
    ],
)
def test_a_cursor_the_server_did_not_give_reads_as_none(cursor: str) -> None:
    tag = encode_cursor(HERE, 0).rsplit(".", 1)[1]
    assert decode_cursor(HERE, cursor.format(tag=tag)) is None


def test_encoding_refuses_a_number_that_is_not_a_place() -> None:
    with pytest.raises(ValueError):
        encode_cursor(HERE, -1)


@pytest.mark.parametrize(
    ("seq", "floor", "head", "expected"),
    [
        (5, 0, 9, 5),  # an ordinary pull
        (9, 0, 9, 9),  # at the head: nothing new
        (0, 0, 9, 0),  # a snapshot of an empty location
        (3, 3, 9, 3),  # exactly at the floor: nothing it needs was dropped
        (2, 3, 9, None),  # below the floor: rows it needs were dropped
        (10, 0, 9, None),  # above the head: never given out here
        (None, 0, 9, None),  # unreadable or of another location
    ],
)
def test_when_a_cursor_must_take_a_snapshot_again(
    seq: int | None, floor: int, head: int, expected: int | None
) -> None:
    assert cursor_position(seq, floor=floor, head=head) == expected
