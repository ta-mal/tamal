-- TM-2043 (proposed, recommended default "propina-despues", waiter loop r106): a tip the guest adds
-- after the bill was charged is charged as its own payment of the check, of its tip alone: amount 0,
-- tip above 0 (`tamal_contracts.pos.Payment.amount`). The bill's sale does not change; its tip counts
-- in the corte and the waiter's tips. Any other payment still has an amount above 0.
alter table public.pos_payment drop constraint pos_payment_amount_check;
alter table public.pos_payment add constraint pos_payment_amount_check
  check (amount > 0 or (amount = 0 and tip > 0));
