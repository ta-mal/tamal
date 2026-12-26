-- #1547 (proposed, recommended default, design addition ERMO to confirm; contract v0.109.0): a dish
-- marked "Alergia" and the kitchen's "Revisado" on it.
--
-- 1. `pos_order_line.allergy`: `OrderLine.allergy` as the contract writes it (`{allergens, other}`,
--    `tamal_contracts.pos.LineAllergy`), or null. Part of what the line is: set once with the line
--    and fixed like its note. It is not in guard_fact_update's lists, so no update may change it, and
--    the push's upsert of a known line leaves it alone (the merge keeps the first version). No unit:
--    nothing to tag with app.tag (docs/tamal/02-data-model.md 3.4).
-- 2. A new value of app.order_event_kind, `allergy_checked`, in the place
--    tamal_contracts.pos.OrderEventKind has it: right after `served`. A Cocina screen's "Revisado"
--    (`data`: `{station_id, line_ids}`). Nothing in this migration uses it (an enum value added in a
--    transaction cannot be used in the same one).
-- 3. `app.pos_order_document` answers the line's allergy and `app.pos_push_write_order` stores it
--    with a new line: their latest definitions with one small change each, made on the text the
--    database holds (`pg_get_functiondef`) as 20261223100000_pos_payment_terminal.sql did, so
--    nothing else in them can drift; each raises if a patched text is not found.

alter table public.pos_order_line add column allergy jsonb;
alter table public.pos_order_line
  add constraint pos_order_line_allergy_object
  check (allergy is null or jsonb_typeof(allergy) = 'object');

alter type app.order_event_kind add value if not exists 'allergy_checked' after 'served';

do $change$
declare
  doc text;
  src text;
begin
  -- the line's allergy in the order's document
  src := pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure);
  doc := replace(src, '''note'', l.note, ''seat'', l.seat,',
                      '''note'', l.note, ''allergy'', l.allergy, ''seat'', l.seat,');
  if doc = src then raise exception 'pos_order_document: the line part was not found'; end if;
  execute doc;

  -- the line's allergy as a push stores a new line
  src := pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure);
  doc := replace(src, 'tax_rate, modifiers, note, seat, station_id,',
                      'tax_rate, modifiers, note, allergy, seat, station_id,');
  if doc = src then raise exception 'pos_push_write_order: the line columns were not found'; end if;
  src := doc;
  doc := replace(src, 'j ->> ''note'', (j ->> ''seat'')::int,',
                      'j ->> ''note'', nullif(j -> ''allergy'', ''null''), (j ->> ''seat'')::int,');
  if doc = src then raise exception 'pos_push_write_order: the line values were not found'; end if;
  execute doc;
end
$change$;
