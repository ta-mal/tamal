-- #1714 (proposed, recommended default "en-espera", waiter loop r29; contract v0.162.0): a dish the
-- waiter holds back ("En espera": the mains after the starters) stays held until someone sends it,
-- across leaving the table, another tablet and a restart. The rules are tamal_pos_core.line_hold
-- (a hold means something only while the line is unsent and counts); the database only keeps the
-- facts.
--
-- 1. `pos_order_line.held` (OrderLine.held; false: not held, also for every line from before) and
--    `hold_changed_at` (its clock, changed_at.hold: the later change wins, like the check of a line).
--    A flag and an instant have no unit: nothing to tag with app.tag (docs/tamal/02-data-model.md
--    3.4).
-- 2. Both may change: guard_fact_update lets them change like check_id. The trigger is rebuilt from
--    its own definition with the columns added, so a column another migration added stays.
-- 3. `app.pos_order_document` answers them and `app.pos_push_write_order` stores and updates them:
--    their latest definitions with small changes, made on the text the database holds
--    (`pg_get_functiondef`) as 20261227110000_pos_order_pickup.sql did; each raises unless the text
--    it patches is found exactly once.

alter table public.pos_order_line
  add column held boolean not null default false,
  add column hold_changed_at timestamptz;

do $change$
declare
  src text;
  pat text;
  patches text[][];
  i int;
begin
  -- the guard: the hold and its clock may change, like check_id
  src := pg_get_triggerdef((select t.oid from pg_trigger t
                            where t.tgrelid = 'public.pos_order_line'::regclass
                              and t.tgname = 'guard_fact_update'));
  pat := 'app.guard_fact_update(''check_id,';
  if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
    raise exception 'guard_fact_update on pos_order_line: check_id was not found once';
  end if;
  src := replace(src, pat, 'app.guard_fact_update(''check_id,held,hold_changed_at,');
  drop trigger guard_fact_update on public.pos_order_line;
  execute src;

  -- the hold and its clock in the order's document
  src := pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure);
  patches := array[
    array['''sent_at'', l.sent_at, ''round_id'', l.round_id,',
          '''sent_at'', l.sent_at, ''round_id'', l.round_id, ''held'', l.held,'],
    array['''discount'', l.discount_changed_at)',
          '''discount'', l.discount_changed_at, ''hold'', l.hold_changed_at)']];
  for i in 1 .. array_length(patches, 1) loop
    pat := patches[i][1];
    if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
      raise exception 'pos_order_document: patch % was not found once', i;
    end if;
    src := replace(src, pat, patches[i][2]);
  end loop;
  execute src;

  -- the same two as a push stores a new line and updates a known one
  src := pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure);
  patches := array[
    array['round_id, void_at,',
          'round_id, held, hold_changed_at, void_at,'],
    array['(j ->> ''round_id'')::uuid,',
          '(j ->> ''round_id'')::uuid, coalesce((j ->> ''held'')::boolean, false), '
          || '(j -> ''changed_at'' ->> ''hold'')::timestamptz,'],
    array['round_id = excluded.round_id,',
          'round_id = excluded.round_id, held = excluded.held, '
          || 'hold_changed_at = excluded.hold_changed_at,'],
    array['l.sent_at, l.round_id,',
          'l.sent_at, l.round_id, l.held, l.hold_changed_at,'],
    array['excluded.sent_at, excluded.round_id,',
          'excluded.sent_at, excluded.round_id, excluded.held, excluded.hold_changed_at,']];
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
