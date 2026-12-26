-- #1575 (proposed, recommended default; contract field `OrderEvent.unproven`): the server marks each order event whose
-- person it could not prove when it first received it (`OrderEvent.unproven`), so the screens skip
-- a forged cook's "Listo" or "Revisado" and still count the real ones.
--
-- 1. `pos_order_event.unproven`: the server's mark, worked out by tamal_pos_core
--    (`event_proofs.with_event_marks`) from the PIN sessions of the device that pushed the event,
--    and written with the event. The table is append-only (no_row_mutation), so the mark is set once
--    and never changes; what a device sends is ignored by the merge before it reaches here. Events
--    stored before this migration keep false: what the screens trusted until now. A boolean has no
--    unit: nothing to tag with app.tag (docs/tamal/02-data-model.md 3.4).
-- 2. `app.pos_order_document` answers the mark and `app.pos_push_write_order` stores it with a new
--    event: their latest definitions with one small change each, made on the text the database
--    holds (`pg_get_functiondef`) as 20261226020000_pos_line_allergy.sql did, so nothing else in
--    them can drift; each raises unless the text it patches is found exactly once.

alter table public.pos_order_event add column unproven boolean not null default false;

do $change$
declare
  doc text;
  src text;
  pat text;
begin
  -- the event's mark in the order's document
  src := pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure);
  pat := '''reason_code'', e.reason_code, ''note'', e.note, ''data'', e.data)';
  if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
    raise exception 'pos_order_document: the event part was not found once';
  end if;
  execute replace(src, pat,
    '''reason_code'', e.reason_code, ''note'', e.note, ''data'', e.data, ''unproven'', e.unproven)');

  -- the event's mark as a push stores a new event
  src := pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure);
  pat := 'reason_code, note, data)';
  if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
    raise exception 'pos_push_write_order: the event columns were not found once';
  end if;
  doc := replace(src, pat, 'reason_code, note, data, unproven)');
  pat := 'j ->> ''reason_code'', j ->> ''note'', coalesce(j -> ''data'', ''{}'')';
  if (length(doc) - length(replace(doc, pat, ''))) / length(pat) <> 1 then
    raise exception 'pos_push_write_order: the event values were not found once';
  end if;
  execute replace(doc, pat,
    'j ->> ''reason_code'', j ->> ''note'', coalesce(j -> ''data'', ''{}''), '
    || 'coalesce((j ->> ''unproven'')::boolean, false)');
end
$change$;
