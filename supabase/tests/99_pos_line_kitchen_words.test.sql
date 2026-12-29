-- #1838: the kitchen's words of an unsent line change in place (pos_order_line.note_changed_at,
-- migrations/20261230040000_pos_line_kitchen_words.sql). The push and the document carry them:
-- apps/api/tests/pos/test_kitchen_words_db.py. Rolled back.
begin;
select * from no_plan();

select has_column('public', 'pos_order_line', 'note_changed_at', 'a line has the clock of its words');
select col_type_is('public', 'pos_order_line', 'note_changed_at', 'timestamp with time zone', 'an instant');
select col_is_null('public', 'pos_order_line', 'note_changed_at', 'null: as created');
select has_column('public', 'pos_order_line', 'sent_words_at', 'and the clock of the words it was sent with');
select col_type_is('public', 'pos_order_line', 'sent_words_at', 'timestamp with time zone', 'an instant too');
select ok(
  pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure)
    like '%''sent_words_at'', l.sent_words_at%',
  'the order document answers the words a line was sent with'
);

select ok(
  pg_get_triggerdef((select t.oid from pg_trigger t
                     where t.tgrelid = 'public.pos_order_line'::regclass
                       and t.tgname = 'guard_fact_update'))
    like '%note,allergy,seat,modifiers,note_changed_at,sent_words_at%',
  'a later push may change the note, the allergy marks, the seat and the options'
);
select ok(
  pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure)
    like '%''note'', l.note_changed_at%',
  'the order document answers their clock'
);
select ok(
  pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure)
    like '%note = excluded.note, allergy = excluded.allergy, seat = excluded.seat, modifiers = excluded.modifiers, note_changed_at = excluded.note_changed_at, sent_words_at = excluded.sent_words_at%',
  'a push updates them on a known line'
);

select * from finish();
rollback;
