-- #1838 (proposed, recommended default "nota-en-cortesia", waiter loop r55; contract v0.201.0): the
-- note, the allergy marks, the seat and the options that cost nothing of an unsent line change in
-- place, under one clock (`changed_at.note`), so a note on a courtesy stays on the line id the
-- manager's proof signs. The rules are tamal_pos_core.kitchen_words (the later change wins; the
-- options that cost something stay as stored); the database only keeps the facts.
--
-- 1. `pos_order_line.note_changed_at` (changed_at.note; null: as created, every line from before)
--    and `sent_words_at` (OrderLine.sent_words_at, the server's: the clock of the words the line
--    was sent with, kept only when the line has other words now; null for every line from
--    before). An instant has no unit: nothing to tag with app.tag (docs/tamal/02-data-model.md
--    3.4).
-- 2. note, allergy, seat, modifiers and the two clocks may change: guard_fact_update lets them
--    change like check_id (a change the merge takes after a send is stored and flagged, never
--    refused). The trigger is rebuilt from its own definition with the columns added, so a column
--    another migration added stays.
-- 3. `app.pos_order_document` answers the two clocks and `app.pos_push_write_order` stores them
--    and updates the four facts of a known line: their latest definitions with small changes,
--    made on the text the database holds (`pg_get_functiondef`) as 20261227120000_pos_line_hold.sql
--    did; each raises unless the text it patches is found exactly once.

alter table public.pos_order_line
  add column note_changed_at timestamptz,
  add column sent_words_at timestamptz;

do $change$
declare
  src text;
  pat text;
  patches text[][];
  i int;
begin
  -- the guard: the kitchen's words and their clock may change, like check_id
  src := pg_get_triggerdef((select t.oid from pg_trigger t
                            where t.tgrelid = 'public.pos_order_line'::regclass
                              and t.tgname = 'guard_fact_update'));
  -- TODO: #1864 refuse here a change of the options that cost something (pos-core alone stops it).
  pat := 'app.guard_fact_update(''check_id,';
  if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
    raise exception 'guard_fact_update on pos_order_line: check_id was not found once';
  end if;
  src := replace(src, pat, 'app.guard_fact_update(''check_id,note,allergy,seat,modifiers,'
                           || 'note_changed_at,sent_words_at,');
  drop trigger guard_fact_update on public.pos_order_line;
  execute src;

  -- the two clocks in the order's document (the four facts are answered already)
  src := pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure);
  patches := array[
    array['''hold'', l.hold_changed_at)',
          '''hold'', l.hold_changed_at, ''note'', l.note_changed_at)'],
    array['''held'', l.held,',
          '''held'', l.held, ''sent_words_at'', l.sent_words_at,']];
  for i in 1 .. array_length(patches, 1) loop
    pat := patches[i][1];
    if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
      raise exception 'pos_order_document: patch % was not found once', i;
    end if;
    src := replace(src, pat, patches[i][2]);
  end loop;
  execute src;

  -- the clocks as a push stores a new line; the four facts and the clocks as it updates a known
  -- one
  src := pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure);
  patches := array[
    array['round_id, held, hold_changed_at, void_at,',
          'round_id, held, hold_changed_at, note_changed_at, sent_words_at, void_at,'],
    array['(j -> ''changed_at'' ->> ''hold'')::timestamptz,',
          '(j -> ''changed_at'' ->> ''hold'')::timestamptz, '
          || '(j -> ''changed_at'' ->> ''note'')::timestamptz, (j ->> ''sent_words_at'')::timestamptz,'],
    array['hold_changed_at = excluded.hold_changed_at,',
          'hold_changed_at = excluded.hold_changed_at, note = excluded.note, '
          || 'allergy = excluded.allergy, seat = excluded.seat, modifiers = excluded.modifiers, '
          || 'note_changed_at = excluded.note_changed_at, sent_words_at = excluded.sent_words_at,'],
    array['l.held, l.hold_changed_at,',
          'l.held, l.hold_changed_at, l.note, l.allergy, l.seat, l.modifiers, l.note_changed_at, '
          || 'l.sent_words_at,'],
    array['excluded.held, excluded.hold_changed_at,',
          'excluded.held, excluded.hold_changed_at, excluded.note, excluded.allergy, '
          || 'excluded.seat, excluded.modifiers, excluded.note_changed_at, excluded.sent_words_at,']];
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
