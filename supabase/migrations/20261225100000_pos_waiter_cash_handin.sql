-- TM-1449 (proposed, recommended default; contract v0.87.0, Payment.at_table and
-- CashMovement.from_staff_id): the cash a waiter takes at the table belongs to the cashier's
-- open shift once she hands it over ("entrega-caja").
--
-- 1. `pos_payment.at_table`: set once with the payment (the server clears it on a payment that is
--    not cash of a waiter of a location whose waiters collect, before it writes).
-- 2. `pos_cash_movement.from_staff_id`: the waiter a `cash_in` receives cash from; only a cash_in.
--    The table is append-only: adding a column and a check is all this does to it.
-- 3. The four functions below are their latest definitions with one small change each, made on
--    the text the database holds (`pg_get_functiondef`), as 20261223100000 did, so nothing else
--    in them can drift: the order document and the cash movement document answer the new field,
--    the two writers store it.

alter table public.pos_payment add column at_table boolean not null default false;

alter table public.pos_cash_movement add column from_staff_id uuid;
alter table public.pos_cash_movement
  add constraint pos_cash_movement_from_staff_only_in
  check (from_staff_id is null or kind = 'cash_in');

do $change$
declare
  doc text;
  src text;
begin
  -- the payment in the order's document
  src := pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure);
  doc := replace(src, '''terminal_id'', p.terminal_id,',
                      '''terminal_id'', p.terminal_id, ''at_table'', p.at_table,');
  if doc = src then raise exception 'pos_order_document: the payment part was not found'; end if;
  execute doc;

  -- the payment as a push stores it
  src := pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure);
  doc := replace(src, E'reference, terminal_id, created_at_device,',
                      E'reference, terminal_id, at_table, created_at_device,');
  if doc = src then raise exception 'pos_push_write_order: the payment columns were not found'; end if;
  src := doc;
  doc := replace(src, '(j ->> ''terminal_id'')::uuid,',
                      '(j ->> ''terminal_id'')::uuid, coalesce((j ->> ''at_table'')::boolean, false),');
  if doc = src then raise exception 'pos_push_write_order: the payment values were not found'; end if;
  execute doc;

  -- the cash movement in its document
  src := pg_get_functiondef('app.pos_cash_movement_document(uuid, uuid)'::regprocedure);
  doc := replace(src, '''corrects_id'', m.corrects_id,',
                      '''corrects_id'', m.corrects_id, ''from_staff_id'', m.from_staff_id,');
  if doc = src then raise exception 'pos_cash_movement_document: the fields were not found'; end if;
  execute doc;

  -- the cash movement as a push stores it
  src := pg_get_functiondef('app.pos_push_write_cash_movement(uuid, jsonb)'::regprocedure);
  doc := replace(src, E'corrects_id, created_at_device,', E'corrects_id, from_staff_id, created_at_device,');
  if doc = src then raise exception 'pos_push_write_cash_movement: the columns were not found'; end if;
  src := doc;
  doc := replace(src, '(d ->> ''corrects_id'')::uuid,', '(d ->> ''corrects_id'')::uuid, (d ->> ''from_staff_id'')::uuid,');
  if doc = src then raise exception 'pos_push_write_cash_movement: the values were not found'; end if;
  execute doc;
end
$change$;
