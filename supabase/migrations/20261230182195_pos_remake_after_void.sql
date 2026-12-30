-- TM-2195 (proposed, recommended default, waiter loop r140): a "Rehacer" made on a tablet that had
-- not seen another tablet's void of the dish.
--
-- One flag (tamal_contracts.pos.SyncFlag): remake_after_void, on an order with a `line_remade`
-- naming a sent line whose void is stamped at or before the remake. Worked out by
-- tamal_pos_core.remake_after_void on every push; it holds and refuses nothing. The remake is the
-- existing `line_remade` event and the void the line's own, so no column changes.

-- `app.sync_flags()` gains the flag at the end, built from the function's current list so flags
-- that migrations of other branches added (whatever order they land in) stay.
do $flags$
declare
  cur constant text[] := app.sync_flags();
begin
  if 'remake_after_void' = any (cur) then
    raise exception 'sync_flags: remake_after_void is already there';
  end if;
  execute format($f$create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $body$
  select array[%s]
$body$$f$,
    (select string_agg(quote_literal(f), ', ' order by n)
     from unnest(cur || 'remake_after_void'::text) with ordinality u(f, n)));
end
$flags$;
