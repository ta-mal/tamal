"""The only memory the mock has: what POS devices pushed since it started.

Enough for a client to develop its sync loop against: push a document, pull it back, see it
in the snapshot. It replaces a document by id; the real merge rules
(docs/tamal/03-api-contract.md section 5) are the backend's job. Restart the mock to reset.
"""

from uuid import UUID

from tamal_contracts.money import compute_order, totals_match
from tamal_contracts.pos import CashMovement, Order, OrderStatus, Shift, ShiftStatus, SyncFlag
from tamal_contracts.sync import PushEntity, PushOutcome, PushResult
from tamal_mock_api import demo


class PosState:
    def __init__(self) -> None:
        self.seq = 0
        self.orders: dict[UUID, tuple[int, Order]] = {}
        self.shifts: dict[UUID, tuple[int, Shift]] = {}
        self.cash: dict[UUID, tuple[int, CashMovement]] = {}
        for order in demo.ORDERS:
            self.orders[order.id] = (0, order)
        self.shifts[demo.OPEN_SHIFT.id] = (0, demo.OPEN_SHIFT)
        for movement in demo.CASH_MOVEMENTS:
            self.cash[movement.id] = (0, movement)

    def _next(self) -> int:
        self.seq += 1
        return self.seq

    def push_order(self, order: Order) -> PushResult:
        flags = [] if totals_match(order) else [SyncFlag.totals_mismatch]
        stored = compute_order(order).model_copy(update={"flags": flags})
        before = self.orders.get(order.id)
        if before is not None and before[1] == stored:
            outcome = PushOutcome.unchanged
        else:
            outcome = PushOutcome.applied if before is None else PushOutcome.merged
            self.orders[order.id] = (self._next(), stored)
        return PushResult(entity=PushEntity.order, id=order.id, outcome=outcome, flags=flags)

    def push_shift(self, shift: Shift) -> PushResult:
        before = self.shifts.get(shift.id)
        if before is not None and before[1] == shift:
            return PushResult(entity=PushEntity.shift, id=shift.id, outcome=PushOutcome.unchanged)
        self.shifts[shift.id] = (self._next(), shift)
        outcome = PushOutcome.applied if before is None else PushOutcome.merged
        return PushResult(entity=PushEntity.shift, id=shift.id, outcome=outcome)

    def push_cash(self, movement: CashMovement) -> PushResult:
        if movement.id in self.cash:  # append-only: the first version wins
            return PushResult(
                entity=PushEntity.cash_movement, id=movement.id, outcome=PushOutcome.unchanged
            )
        self.cash[movement.id] = (self._next(), movement)
        return PushResult(
            entity=PushEntity.cash_movement, id=movement.id, outcome=PushOutcome.applied
        )

    def open_orders(self) -> list[Order]:
        return [o for _, o in self.orders.values() if o.status is OrderStatus.open]

    def open_shifts(self) -> list[Shift]:
        return [s for _, s in self.shifts.values() if s.status is ShiftStatus.open]

    def orders_after(self, seq: int) -> list[Order]:
        return [o for s, o in sorted(self.orders.values(), key=lambda x: x[0]) if s > seq]

    def shifts_after(self, seq: int) -> list[Shift]:
        return [x for s, x in sorted(self.shifts.values(), key=lambda x: x[0]) if s > seq]

    def cash_after(self, seq: int) -> list[CashMovement]:
        return [x for s, x in sorted(self.cash.values(), key=lambda x: x[0]) if s > seq]


STATE = PosState()
