-- #1649 (proposed, recommended default "para-cuando", waiter loop r18; contract v0.135.0): a take-out
-- for later. The cashier says when the guest comes (Order.pickup_at, with its own clock
-- changed_at.pickup); its sent dishes are held from the kitchen until 15 minutes before that time on
-- the server's clock (Order.pickup_due_at, the server's), or until "Mandar ya" (a kitchen_fired event).
-- The rules are tamal_pos_core.pickup; the database only keeps the facts.
--
-- 1. A new value of app.order_event_kind, `kitchen_fired`, last, where tamal_contracts.pos.OrderEventKind
--    has it. Its data is {}.
-- 2. `pos_order.pickup_at` (the device's clock, null: now), `pickup_changed_at` (its clock: the later
--    change wins, like the name) and `pickup_due_at` (pickup_at on the server's clock, worked out by
--    the merge from the push's clocks when the server first holds that change; null until then).
--    Instants have no unit: nothing to tag with app.tag (docs/tamal/02-data-model.md 3.4). None is in
--    guard_fixed_columns: all three change.
-- 3. `app.pos_order_document` answers them and `app.pos_push_write_order` stores and updates them:
--    their latest definitions with small changes, made on the text the database holds
--    (`pg_get_functiondef`) as 20261226030000_pos_order_event_unproven.sql did; each raises unless the
--    text it patches is found exactly once.

alter type app.order_event_kind add value if not exists 'kitchen_fired';

alter table public.pos_order
  add column pickup_at timestamptz,
  add column pickup_changed_at timestamptz,
  add column pickup_due_at timestamptz;

do $change$
declare
  src text;
  pat text;
  patches text[][];
  i int;
begin
  -- the pickup time, its clock and the server's reading in the order's document
  src := pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure);
  patches := array[
    array['''note'', o.note, ''name'', o.name,',
          '''note'', o.note, ''name'', o.name, ''pickup_at'', o.pickup_at, '
          || '''pickup_due_at'', o.pickup_due_at,'],
    array['''name'', o.name_changed_at,',
          '''name'', o.name_changed_at, ''pickup'', o.pickup_changed_at,']];
  for i in 1 .. array_length(patches, 1) loop
    pat := patches[i][1];
    if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
      raise exception 'pos_order_document: patch % was not found once', i;
    end if;
    src := replace(src, pat, patches[i][2]);
  end loop;
  execute src;

  -- the same three as a push stores a new order and updates a known one
  src := pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure);
  patches := array[
    array['merged_into_order_id, note, name, discount,',
          'merged_into_order_id, note, name, pickup_at, pickup_due_at, discount,'],
    array['note_changed_at, name_changed_at, channel_changed_at,',
          'note_changed_at, name_changed_at, pickup_changed_at, channel_changed_at,'],
    array['d ->> ''name'',',
          'd ->> ''name'', (d ->> ''pickup_at'')::timestamptz, (d ->> ''pickup_due_at'')::timestamptz,'],
    array['(d -> ''changed_at'' ->> ''name'')::timestamptz,',
          '(d -> ''changed_at'' ->> ''name'')::timestamptz, '
          || '(d -> ''changed_at'' ->> ''pickup'')::timestamptz,'],
    array['name = excluded.name,',
          'name = excluded.name, pickup_at = excluded.pickup_at, pickup_due_at = excluded.pickup_due_at,'],
    array['name_changed_at = excluded.name_changed_at,',
          'name_changed_at = excluded.name_changed_at, pickup_changed_at = excluded.pickup_changed_at,']];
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
