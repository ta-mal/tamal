"""TM-176: the real server's shift sum (`tamal_pos_core.shift_report`) gives the mock's report for
the demo restaurant's shift, number for number: the contract's example is what a device prints.

The real server names people by first name (`order_reads.short_names`); the mock prints the demo's
names as they are, so here both take the mock's names."""

from tamal_mock_api import demo
from tamal_mock_api.state import _STAFF_NAMES, PosState
from tamal_pos_core.shift_report import shift_report


def test_the_demo_shift_report_is_the_mocks() -> None:
    state = PosState()  # the demo as the mock starts, whatever other tests pushed to its STATE
    shift = state.shifts[demo.SHIFT][1]
    orders = [order for _, order in state.orders.values()]
    movements = [movement for _, movement in state.cash.values()]
    ours = shift_report(
        shift,
        orders,
        movements,
        location_name=state.location[1].name,
        names=_STAFF_NAMES,
        shifts=[s for _, s in state.shifts.values()],
    )
    assert ours == state.shift_report(demo.SHIFT)
    assert ours.net_sales > 0 and ours.by_method  # the demo shift sold something
