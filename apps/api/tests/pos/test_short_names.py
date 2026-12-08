"""TM-176: a shift report names people by first name, never by their whole name (the rule of
`app.staff_names`, which the sales readers use): the first word; with the initial of the second
when two people of the report share a first name; a number when even that repeats."""

from uuid import UUID

from mermia_api.pos.order_reads import short_names

A, B, C, D = (UUID(int=n) for n in (1, 2, 3, 4))


def test_the_first_word_only() -> None:
    assert short_names({A: "Luis Martínez Gómez", B: "  Ana  "}) == {A: "Luis", B: "Ana"}


def test_two_people_with_one_first_name_get_their_initial() -> None:
    names = short_names({A: "Luis Martínez", B: "Luis gómez", C: "Ana Paz"})
    assert names == {A: "Luis M.", B: "Luis G.", C: "Ana"}


def test_the_same_label_twice_is_numbered_in_id_order() -> None:
    names = short_names({B: "Luis Martínez", A: "Luis Mora", C: "Luis"})
    assert names == {A: "Luis M.", B: "Luis M. (2)", C: "Luis"}


def test_a_blank_name_is_left_out() -> None:
    assert short_names({A: "   ", D: "Pedro"}) == {D: "Pedro"}
