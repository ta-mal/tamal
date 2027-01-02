-- #1829 (proposed, recommended default "cambiar-forma-de-pago", waiter loop r51; contract note
-- changes/contract/TM-1829.md, Payment.replaces_payment_id): "Cambiar forma de pago" on a closed bill, with one manager's PIN and
-- no reopening. The tablet reverses the payment (reason `change_method`) and adds a new payment of
-- the same check, amount and tip with another method that names the one it replaces. The rules are
-- tamal_pos_core.change_method; the database only keeps the facts.
--
-- 1. `pos_payment.replaces_payment_id`: set once with the payment, like `terminal_id` and
--    `at_table` (the guard lets only the reversal and the reference change). No foreign key: the
--    server stores what a device pushes and never refuses it; a pointer at a payment it does not
--    hold replaces nothing (the rules read the document). An id has no unit: nothing to tag.
-- 2. `app.pos_order_document` answers it with the payment and `app.pos_push_write_order` stores it:
--    their latest definitions with one small change each, made on the text the database holds
--    (`pg_get_functiondef`) as 20261225100000_pos_waiter_cash_handin.sql did; each raises unless
--    the text it patches is found exactly once.

alter table public.pos_payment add column replaces_payment_id uuid;

do $change$
declare
  src text;
  pat text;
  patches text[][];
  i int;
begin
  -- the payment in the order's document
  src := pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure);
  pat := '''at_table'', p.at_table,';
  if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
    raise exception 'pos_order_document: the payment''s at_table was not found once';
  end if;
  src := replace(src, pat, '''at_table'', p.at_table, ''replaces_payment_id'', p.replaces_payment_id,');
  execute src;

  -- the payment as a push stores it (set once: never in the update)
  src := pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure);
  patches := array[
    array['reference, terminal_id, at_table, created_at_device,',
          'reference, terminal_id, at_table, replaces_payment_id, created_at_device,'],
    array['coalesce((j ->> ''at_table'')::boolean, false),',
          'coalesce((j ->> ''at_table'')::boolean, false), (j ->> ''replaces_payment_id'')::uuid,']];
  for i in 1 .. array_length(patches, 1) loop
    pat := patches[i][1];
    if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
      raise exception 'pos_push_write_order: patch % was not found once', i;
    end if;
    src := replace(src, pat, patches[i][2]);
  end loop;
  execute src;
end
$change$;
