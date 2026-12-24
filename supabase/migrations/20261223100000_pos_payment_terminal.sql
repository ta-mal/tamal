-- TM-1399 (proposed, recommended default; contract v0.78.0, Payment.terminal_id and
-- PosSettings.card_terminals): the cashier says which card terminal a card payment went through.
--
-- 1. `pos_payment.terminal_id`: set once with the payment. No foreign key: a push never refuses a
--    sale that already happened, so an unknown id is stored too; the income statement counts a
--    payment of a terminal that does not exist at its location, or that was not in use on the
--    order's business day, as if it named none (it takes the day's only terminal, if the branch
--    has exactly one, else the general percentage), see `app.card_terminal_on` (TM-1400).
-- 2. The three functions below are their latest definitions with one small change each, made on
--    the text the database holds (`pg_get_functiondef`), so nothing else in them can drift:
--    - `app.pos_order_document` answers `terminal_id` with the payment;
--    - `app.pos_push_write_order` stores it with the payment (never changed by a later push);
--    - `app.income_statement_days`: "the one place that says whose a card payment is" (the
--      TM-1400 comment in its `charges` part) puts the payment's own terminal first.
-- 3. A change of a terminal (name, days) is a `settings` change for its location: devices read
--    the terminals in `PosSettings.card_terminals`, so a pull brings them (never the percentage).

alter table public.pos_payment add column terminal_id uuid;

create function app.sync_card_terminal_changed() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.record_sync_change(new.tenant_id, new.location_id, 'settings', new.tenant_id);
  return null;
end
$$;
create constraint trigger sync_card_terminal after insert or update on public.card_terminal
  deferrable initially deferred
  for each row execute function app.sync_card_terminal_changed();

do $change$
declare
  doc text;
  src text;
begin
  -- the payment in the order's document
  src := pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure);
  doc := replace(src, '''reference'', p.reference, ''created_at'', p.created_at_device',
                      '''reference'', p.reference, ''terminal_id'', p.terminal_id, ''created_at'', p.created_at_device');
  if doc = src then raise exception 'pos_order_document: the payment part was not found'; end if;
  execute doc;

  -- the payment as a push stores it
  src := pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure);
  doc := replace(src, E'tendered, change,\n    reference, created_at_device,',
                      E'tendered, change,\n    reference, terminal_id, created_at_device,');
  if doc = src then raise exception 'pos_push_write_order: the payment columns were not found'; end if;
  src := doc;
  doc := replace(src, '(j ->> ''change'')::bigint, j ->> ''reference'',',
                      '(j ->> ''change'')::bigint, j ->> ''reference'', (j ->> ''terminal_id'')::uuid,');
  if doc = src then raise exception 'pos_push_write_order: the payment values were not found'; end if;
  execute doc;

  -- whose a card payment is
  src := pg_get_functiondef('app.income_statement_days(uuid, uuid[], date, date)'::regprocedure);
  doc := replace(src, 'select f.location_id, f.day, t.terminal_id, sum(y.amount + y.tip)::bigint as charged',
                      'select f.location_id, f.day, coalesce(pt.id, t.terminal_id) as terminal_id, sum(y.amount + y.tip)::bigint as charged');
  if doc = src then raise exception 'income_statement_days: the charges select was not found'; end if;
  src := doc;
  doc := replace(src, E'    join day_terminal t on t.location_id = f.location_id and t.day = f.day\n    group by f.location_id, f.day, t.terminal_id',
                      E'    join day_terminal t on t.location_id = f.location_id and t.day = f.day\n'
                      || E'    left join public.card_terminal pt on pt.tenant_id = p_tenant and pt.id = y.terminal_id\n'
                      || E'     and pt.location_id = f.location_id and pt.starts_on <= f.day and (pt.ends_on is null or pt.ends_on >= f.day)\n'
                      || E'    group by f.location_id, f.day, coalesce(pt.id, t.terminal_id)');
  if doc = src then raise exception 'income_statement_days: the charges join was not found'; end if;
  execute doc;
end
$change$;
