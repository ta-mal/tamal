-- #2049 (proposed, recommended default "anulacion-rapida", waiter loop r108): the waiter who sent a
-- dish takes it back with no manager's PIN for a few seconds after Enviar. The rule is
-- tamal_pos_core.quick_void; the database keeps the void's mark and the server's own receipts the
-- rule reads (CLAUDE.md 2026-12-21: a window that skips a manager's PIN is enforced by the server's
-- clock too, never by the device's alone).
--
-- 1. `pos_order_line.void_quick` (LineVoid.quick; false: an ordinary void, also every void from
--    before). Part of the void: guard_fact_update keeps it with the other void columns (set once
--    with the void, only an earlier void replaces it), and a replacing void with another `quick`
--    is a new receipt for app.pos_order_line_stamp_void_received.
-- 2. `pos_order_line.sent_received_at`: when the server first stored the line as sent, by the
--    database's clock. Set by the trigger below when a row is first written with `sent_at`, or
--    when `sent_at` goes from null to a date; kept after that, also when a proven earlier
--    `sent_at` replaces the held one (the first receipt stands). Never a device's: the push's
--    upsert does not name it, an insert's own value is overwritten here, and an update that
--    names another one is refused by guard_fact_update (it runs first, by name). No backfill: a
--    line sent before this migration has no receipt, and no quick void of it is exempt (the
--    feature is new, so that is only safe).
--    A flag and an instant have no unit: nothing to tag with app.tag (docs/tamal/02-data-model.md
--    3.4).
-- 3. `app.pos_order_document` answers `void.quick` and `app.pos_push_write_order` stores it: their
--    latest definitions with small changes, made on the text the database holds
--    (`pg_get_functiondef`) as 20261227120000_pos_line_hold.sql did; each raises unless the text
--    it patches is found exactly once. The guard and the void stamp are patched the same way.
-- 4. `app.pos_push_quick_void_receipts`: the receipts a quick void is judged by, scoped like
--    app.pos_push_fold_receipts (which stays as it is for the pushes near a fold).

alter table public.pos_order_line
  add column void_quick boolean not null default false,
  add column sent_received_at timestamptz;
alter table public.pos_order_line
  add constraint pos_order_line_void_quick_has_void check (not void_quick or void_at is not null);

create function app.pos_order_line_stamp_sent_received() returns trigger
language plpgsql set search_path = ''
as $$
begin
  -- The first time the row holds a send, the transaction's clock; after that the receipt stands.
  -- A line written sent before this migration keeps none: a later write of its row stamps
  -- nothing, since a late stamp would read an old send as a fresh one.
  if tg_op = 'INSERT' or old.sent_at is null then
    -- TODO: #1617 `now()` is the transaction's start, as an event's `created_at` and a void's
    -- receipt; stamp them after the order's lock (or with `clock_timestamp()`).
    new.sent_received_at := case when new.sent_at is not null then now() end;
  else
    new.sent_received_at := old.sent_received_at;
  end if;
  return new;
end
$$;
create trigger stamp_sent_received before insert or update on public.pos_order_line
  for each row execute function app.pos_order_line_stamp_sent_received();

do $change$
declare
  src text;
  pat text;
  patches text[][];
  i int;
begin
  -- the guard: `void_quick` is kept with the void (only an earlier void replaces it)
  src := pg_get_triggerdef((select t.oid from pg_trigger t
                            where t.tgrelid = 'public.pos_order_line'::regclass
                              and t.tgname = 'guard_fact_update'));
  pat := ',void_was_prepared''';
  if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
    raise exception 'guard_fact_update on pos_order_line: void_was_prepared was not found once';
  end if;
  src := replace(src, pat, ',void_was_prepared,void_quick''');
  drop trigger guard_fact_update on public.pos_order_line;
  execute src;

  -- the void's receipt: a replacing void with another `quick` is a new receipt
  src := pg_get_functiondef('app.pos_order_line_stamp_void_received()'::regprocedure);
  patches := array[
    array['old.void_note, old.void_was_prepared)',
          'old.void_note, old.void_was_prepared, old.void_quick)'],
    array['new.void_note, new.void_was_prepared)',
          'new.void_note, new.void_was_prepared, new.void_quick)']];
  for i in 1 .. array_length(patches, 1) loop
    pat := patches[i][1];
    if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
      raise exception 'pos_order_line_stamp_void_received: patch % was not found once', i;
    end if;
    src := replace(src, pat, patches[i][2]);
  end loop;
  execute src;

  -- `void.quick` in the order's document
  src := pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure);
  pat := '''was_prepared'', l.void_was_prepared) end,';
  if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
    raise exception 'pos_order_document: the void part was not found once';
  end if;
  src := replace(src, pat, '''was_prepared'', l.void_was_prepared, ''quick'', l.void_quick) end,');
  execute src;

  -- the same as a push stores a new line and updates a known one's void
  src := pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure);
  patches := array[
    array['void_note, void_was_prepared, replaces_line_id,',
          'void_note, void_was_prepared, void_quick, replaces_line_id,'],
    array['(j -> ''void'' ->> ''was_prepared'')::boolean,',
          '(j -> ''void'' ->> ''was_prepared'')::boolean, '
          || 'coalesce((j -> ''void'' ->> ''quick'')::boolean, false),'],
    array['void_was_prepared = excluded.void_was_prepared',
          'void_was_prepared = excluded.void_was_prepared, void_quick = excluded.void_quick'],
    array['l.void_note, l.void_was_prepared)',
          'l.void_note, l.void_was_prepared, l.void_quick)'],
    array['excluded.void_was_prepared);',
          'excluded.void_was_prepared, excluded.void_quick);']];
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

-- When the server first stored each line of the orders a push names as sent, stored the void each
-- holds, and first stored each of their events that a quick void is weighed against (`merged_in`,
-- for the folds, and the ones that say the kitchen or the floor got to a dish:
-- `tamal_pos_core.quick_void.STARTS`), by its own clock. Same scope as `pos_push_documents`: the
-- device's own tenant and location, nothing else.
create function app.pos_push_quick_void_receipts(p_device_id uuid, p_orders uuid[])
returns table (kind text, id uuid, received_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    select 'sent'::text, l.id, l.sent_received_at
    from public.pos_order_line l
    where l.order_id = any (p_orders) and l.tenant_id = t and l.location_id = loc
      and l.sent_received_at is not null
    union all
    select 'void'::text, l.id, l.void_received_at
    from public.pos_order_line l
    where l.order_id = any (p_orders) and l.tenant_id = t and l.location_id = loc
      and l.void_received_at is not null
    union all
    select 'event'::text, e.id, e.created_at
    from public.pos_order_event e
    where e.order_id = any (p_orders) and e.tenant_id = t and e.location_id = loc
      and e.kind in ('merged_in', 'kitchen_ready', 'served', 'line_remade', 'allergy_checked');
end
$$;

revoke all on function app.pos_push_quick_void_receipts(uuid, uuid[]) from public, anon, authenticated;
grant execute on function app.pos_push_quick_void_receipts(uuid, uuid[]) to service_role;
