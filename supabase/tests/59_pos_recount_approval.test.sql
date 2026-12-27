-- #175 (proposed, "recontar-pin"). Layer: push apply. A close keeps the manager who allowed it and
-- the proof (supabase/migrations/20261227000000_pos_recount_approval.sql, contract v0.146.0
-- ShiftClose.authorized_by, authorization_proof): the push stores them with the close, the
-- document gives them back, they change only with the close, a close from before v0.146.0 reads
-- them as null, the proof takes the contract's one spelling, and a proof with no manager is stored
-- (never refused).
begin;
select * from no_plan();

insert into public.tenant (id, name) values ('f0175000-0000-7000-8000-000000000000', 'Recuentos');
insert into public.location (tenant_id, id, name, timezone) values
  ('f0175000-0000-7000-8000-000000000000', 'f0175000-0000-7000-8000-0000000000a1', 'Uno', 'America/Mexico_City');
insert into public.app_user (id, name) values ('f0175000-0000-7000-8000-00000000000e', 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  ('f0175000-0000-7000-8000-0000000000d1', 'f0175000-0000-7000-8000-000000000000', 'f0175000-0000-7000-8000-0000000000a1',
   'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('d0175'::bytea), 'hex'), 'f0175000-0000-7000-8000-00000000000e');

-- A closed shift as the merge returns it; a null `by_` or `proof` leaves the key out.
create function pg_temp.closed(id text, by_ text, proof text, at_ text default '2026-12-03T22:00:00-06:00') returns jsonb
language sql as $$
  select jsonb_build_object(
    'id', id, 'location_id', 'f0175000-0000-7000-8000-0000000000a1',
    'device_id', 'f0175000-0000-7000-8000-0000000000d1', 'business_date', '2026-12-03',
    'opened_at', '2026-12-03T14:00:00-06:00', 'opened_by', 'f0175000-0000-7000-8000-0000000000b1',
    'opening_float', 150000, 'status', 'closed', 'updated_at', '2026-12-03T22:00:00-06:00',
    'flags', '[]'::jsonb,
    'close', jsonb_strip_nulls(jsonb_build_object(
      'at', at_, 'by', 'f0175000-0000-7000-8000-0000000000b1',
      'counted', jsonb_build_array(jsonb_build_object('denomination', 100000, 'count', 1)),
      'counted_cash', 100000, 'expected_cash', 100000, 'difference', 0,
      'recount_reason', 'Faltó un billete', 'authorized_by', by_, 'authorization_proof', proof))) $$;
create function pg_temp.attempt(stmt text) returns text language plpgsql as $$
begin
  execute stmt;
  return 'OK';
exception when others then
  return 'ERR ' || sqlstate;
end $$;

select lives_ok($$select app.pos_push_write_shift('f0175000-0000-7000-8000-0000000000d1',
                  pg_temp.closed('f0175000-0000-7000-8000-00000000c001', 'f0175000-0000-7000-8000-0000000000b2',
                    'O/MPp/EmZ+Gyer4uwf933a8hUkvD+KpxjieGD7dubok='))$$,
                'a close allowed by a manager is written');
select is((select (close_authorized_by, close_authorization_proof)::text from public.pos_shift
           where id = 'f0175000-0000-7000-8000-00000000c001'),
          '(f0175000-0000-7000-8000-0000000000b2,O/MPp/EmZ+Gyer4uwf933a8hUkvD+KpxjieGD7dubok=)',
          'and stored with the close');
select is(app.pos_shift_document('f0175000-0000-7000-8000-000000000000', 'f0175000-0000-7000-8000-00000000c001')
            -> 'close' ->> 'authorized_by',
          'f0175000-0000-7000-8000-0000000000b2', 'the document gives the manager back in the close');
select is(app.pos_shift_document('f0175000-0000-7000-8000-000000000000', 'f0175000-0000-7000-8000-00000000c001')
            -> 'close' ->> 'authorization_proof',
          'O/MPp/EmZ+Gyer4uwf933a8hUkvD+KpxjieGD7dubok=', 'and the proof');

select is(pg_temp.attempt($$update public.pos_shift set closed_at = '2026-12-03T23:00:00-06:00',
                              close_authorized_by = null, close_authorization_proof = null
                            where id = 'f0175000-0000-7000-8000-00000000c001'$$),
          'ERR 42501', 'a later close changes nothing: the approval changes only with an earlier close');
select is(pg_temp.attempt($$update public.pos_shift set close_authorization_proof = 'O/MPp/EmZ+Gyer4uwf933a8hUkvD+KpxjieGD7dubol='
                            where id = 'f0175000-0000-7000-8000-00000000c001'$$),
          'ERR 23514', 'a proof takes the contract''s one spelling');
select lives_ok($$select app.pos_push_write_shift('f0175000-0000-7000-8000-0000000000d1',
                  pg_temp.closed('f0175000-0000-7000-8000-00000000c001', null, null, '2026-12-03T21:00:00-06:00'))$$,
                'an earlier close with no approval is pushed through the write');
select is((select num_nonnulls(close_authorized_by, close_authorization_proof) from public.pos_shift
           where id = 'f0175000-0000-7000-8000-00000000c001'),
          0, 'and replaces the kept one, approval and all');

select lives_ok($$select app.pos_push_write_shift('f0175000-0000-7000-8000-0000000000d1',
                  pg_temp.closed('f0175000-0000-7000-8000-00000000c002', null,
                    'O/MPp/EmZ+Gyer4uwf933a8hUkvD+KpxjieGD7dubok='))$$,
                'a proof with no manager is stored, never refused');
select is(app.pos_shift_document('f0175000-0000-7000-8000-000000000000', 'f0175000-0000-7000-8000-00000000c002')
            -> 'close' -> 'authorized_by',
          'null'::jsonb, 'and reads with no manager');

select * from finish();
rollback;
