"""TM-2298 (proposed, recommended default (blind loop r160)) in the mock: the shift's report (the
real server's sum, `tamal_pos_core.shift_report`) says the cash tips waiters kept
(`tips_kept_by_waiters`) and whom the drawer owes tips (`tips_owed_by_waiter`), so the corte's
tip block adds up and the close can name the waiter."""

from tamal_mock_api import demo
from tamal_mock_api.state import PosState


def _collecting() -> PosState:
    state = PosState()
    version, location = state.location
    state.location = (version, location.model_copy(update={"waiters_collect": True}))
    return state


def test_the_demo_corte_names_who_is_owed_and_its_tip_block_adds_up() -> None:
    report = _collecting().shift_report(demo.SHIFT)
    assert report.tips_owed_to_waiters > 0
    assert [row.staff_id for row in report.tips_owed_by_waiter] == [demo.ANA]
    assert sum(row.amount for row in report.tips_owed_by_waiter) == report.tips_owed_to_waiters
    assert report.staff_names[demo.ANA] == "Ana"
    kept = report.tips_kept_by_waiters
    assert kept == sum(h.tips for h in report.hand_ins)
    # every tip of the demo shift is a waiter's: the three lines are the total
    assert report.tips == kept + report.tips_paid_to_waiters + report.tips_owed_to_waiters


def test_where_waiters_do_not_collect_the_report_names_nobody() -> None:
    report = PosState().shift_report(demo.SHIFT)
    assert report.tips_owed_by_waiter == []
    assert report.tips_owed_by_waiter_omitted == 0
