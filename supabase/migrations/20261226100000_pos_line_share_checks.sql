-- #1618 (proposed, recommended default, waiter loop r13; contract v0.127.0,
-- OrderLine.share_check_ids): a dish shared by two or more checks in equal parts (a botana two
-- guests split). The money rules divide it (tamal_contracts.money.line_shares); the database only
-- keeps which checks share it.
--
-- 1. `pos_order_line.share_check_ids`: the checks, in id order as the merge leaves them; empty when
--    the dish is on `check_id` alone. Two to twenty, `check_id` among them (the contract's model
--    refuses anything else first). No foreign key on an array: the merge keeps every check a share
--    points at in the document (contract 5.1 rule 4), and the push deletes only the checks the
--    document no longer has. Ids have no unit: nothing to tag with app.tag
--    (docs/tamal/02-data-model.md 3.4).
-- 2. It is part of the line's `check` fact (clock `check_changed_at`): guard_fact_update lets it
--    change like `check_id`. The trigger is rebuilt from its own definition with the column added,
--    so a column another migration added to the list stays.
-- 3. `app.pos_order_document` answers it and `app.pos_push_write_order` stores and updates it: their
--    latest definitions with small changes, made on the text the database holds
--    (`pg_get_functiondef`) as 20261226020000_pos_line_allergy.sql did; each raises if a patched
--    text is not found.

alter table public.pos_order_line add column share_check_ids uuid[] not null default '{}';
alter table public.pos_order_line
  add constraint pos_order_line_share_check_ids_valid
  check (
    cardinality(share_check_ids) = 0
    or (cardinality(share_check_ids) between 2 and 20 and check_id = any (share_check_ids))
  );

do $change$
declare
  doc text;
  src text;
begin
  -- the guard: share_check_ids may change, like check_id
  src := pg_get_triggerdef((select t.oid from pg_trigger t
                            where t.tgrelid = 'public.pos_order_line'::regclass
                              and t.tgname = 'guard_fact_update'));
  doc := replace(src, 'app.guard_fact_update(''check_id,', 'app.guard_fact_update(''check_id,share_check_ids,');
  if doc = src then raise exception 'guard_fact_update on pos_order_line: check_id was not found'; end if;
  drop trigger guard_fact_update on public.pos_order_line;
  execute doc;

  -- the checks that share a dish in the order's document
  src := pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure);
  doc := replace(src, '''check_id'', l.check_id,',
                      '''check_id'', l.check_id, ''share_check_ids'', to_jsonb(l.share_check_ids),');
  if doc = src then raise exception 'pos_order_document: the line check was not found'; end if;
  execute doc;

  -- the checks that share a dish as a push stores a line, and updates a known one
  src := pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure);
  doc := replace(src, 'order_id, check_id, menu_item_id,',
                      'order_id, check_id, share_check_ids, menu_item_id,');
  if doc = src then raise exception 'pos_push_write_order: the line columns were not found'; end if;
  src := doc;
  doc := replace(src, '(j ->> ''check_id'')::uuid, (j ->> ''menu_item_id'')::uuid,',
                      '(j ->> ''check_id'')::uuid, array(select s.id::uuid from jsonb_array_elements_text('
                      || 'coalesce(nullif(j -> ''share_check_ids'', ''null''), ''[]'')) with ordinality '
                      || 's(id, n) order by s.n), (j ->> ''menu_item_id'')::uuid,');
  if doc = src then raise exception 'pos_push_write_order: the line values were not found'; end if;
  src := doc;
  doc := replace(src, 'check_id = excluded.check_id, check_changed_at = excluded.check_changed_at,',
                      'check_id = excluded.check_id, share_check_ids = excluded.share_check_ids, '
                      || 'check_changed_at = excluded.check_changed_at,');
  if doc = src then raise exception 'pos_push_write_order: the line update was not found'; end if;
  src := doc;
  doc := replace(src, '(l.check_id, l.check_changed_at,', '(l.check_id, l.share_check_ids, l.check_changed_at,');
  if doc = src then raise exception 'pos_push_write_order: the stored line check was not found'; end if;
  src := doc;
  doc := replace(src, '(excluded.check_id, excluded.check_changed_at,',
                      '(excluded.check_id, excluded.share_check_ids, excluded.check_changed_at,');
  if doc = src then raise exception 'pos_push_write_order: the pushed line check was not found'; end if;
  execute doc;
end
$change$;
