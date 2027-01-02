-- TM-2295 (proposed, recommended default, waiter loop r159; contract note TM-2295): a dish moved to
-- another seat, sent or not, keeps its new seat across another tablet, a restart and the pull. The
-- rules are tamal_pos_core.merge (the seat is a line fact with its own clock) and
-- tamal_pos_core.seat_moves (a move across a cobro is applied like any fact and flagged); the
-- database only keeps the facts.
--
-- 1. `pos_order_line.seat_changed_at` (its clock, changed_at.seat: the later move wins, like the
--    check of a line; null for every line from before: as created). An instant has no unit:
--    nothing to tag with app.tag (docs/tamal/02-data-model.md 3.4).
-- 2. `seat` and its clock may change: guard_fact_update lets them change like check_id. The
--    trigger is rebuilt from its own definition with the columns added, so a column another
--    migration added stays.
-- 3. `app.pos_order_document` answers the clock and `app.pos_push_write_order` stores it and
--    updates the seat and its clock of a known line: their latest definitions with small changes,
--    made on the text the database holds (`pg_get_functiondef`) as 20261227120000_pos_line_hold.sql
--    did; each raises unless the text it patches is found exactly once.

alter table public.pos_order_line
  add column seat_changed_at timestamptz;

do $change$
declare
  src text;
  pat text;
  patches text[][];
  i int;
begin
  -- the guard: the seat and its clock may change, like check_id
  src := pg_get_triggerdef((select t.oid from pg_trigger t
                            where t.tgrelid = 'public.pos_order_line'::regclass
                              and t.tgname = 'guard_fact_update'));
  pat := 'app.guard_fact_update(''check_id,';
  if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
    raise exception 'guard_fact_update on pos_order_line: check_id was not found once';
  end if;
  src := replace(src, pat, 'app.guard_fact_update(''check_id,seat,seat_changed_at,');
  drop trigger guard_fact_update on public.pos_order_line;
  execute src;

  -- the seat's clock in the order's document (the seat is already there)
  src := pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure);
  pat := '''hold'', l.hold_changed_at)';
  if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
    raise exception 'pos_order_document: the line clocks were not found once';
  end if;
  src := replace(src, pat, '''hold'', l.hold_changed_at, ''seat'', l.seat_changed_at)');
  execute src;

  -- the clock as a push stores a new line; the seat and its clock as it updates a known one
  src := pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure);
  patches := array[
    array['round_id, held, hold_changed_at, void_at,',
          'round_id, held, hold_changed_at, seat_changed_at, void_at,'],
    array['(j -> ''changed_at'' ->> ''hold'')::timestamptz,',
          '(j -> ''changed_at'' ->> ''hold'')::timestamptz, '
          || '(j -> ''changed_at'' ->> ''seat'')::timestamptz,'],
    array['held = excluded.held, hold_changed_at = excluded.hold_changed_at,',
          'held = excluded.held, hold_changed_at = excluded.hold_changed_at, '
          || 'seat = excluded.seat, seat_changed_at = excluded.seat_changed_at,'],
    array['l.held, l.hold_changed_at,',
          'l.held, l.hold_changed_at, l.seat, l.seat_changed_at,'],
    array['excluded.held, excluded.hold_changed_at,',
          'excluded.held, excluded.hold_changed_at, excluded.seat, excluded.seat_changed_at,']];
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
