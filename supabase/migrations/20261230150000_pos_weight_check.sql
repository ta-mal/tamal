-- TM-2102 (proposed, recommended default, waiter loop r115): a weight typed with a slip (35
-- instead of 0.35 kg).
--
-- One flag (tamal_contracts.pos.SyncFlag): weight_check, on an order with a line of a dish sold
-- by weight that the server first learns of weighing over 5 kg or charging over $2,000.00 (its
-- options included), both strictly (tamal_contracts.money.WEIGHT_CHECK_KG,
-- WEIGHT_CHECK_CENTAVOS). Raised by tamal_pos_core.weight_check when the push arrives and kept;
-- it holds and refuses nothing.

-- `app.sync_flags()` gains the flag at the end, built from the function's current list so flags
-- that migrations of other branches added (whatever order they land in) stay.
do $flags$
declare
  cur constant text[] := app.sync_flags();
begin
  if 'weight_check' = any (cur) then
    raise exception 'sync_flags: weight_check is already there';
  end if;
  execute format($f$create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $body$
  select array[%s]
$body$$f$,
    (select string_agg(quote_literal(f), ', ' order by n)
     from unnest(cur || 'weight_check'::text) with ordinality u(f, n)));
end
$flags$;
