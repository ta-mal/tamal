-- TM-2258 (ERMO, 2027-01-01, "fondo-corregir"). Layer: push apply. A shift's corrections of its
-- opening float (supabase/migrations/20270101122258_pos_shift_float_correction.sql, contract
-- Shift.float_corrections): the push stores them and the document gives them back; a write that drops
-- or changes one the row holds is refused; the shift's own opening_float never changes; the list takes
-- at most 20; float_corrected is a flag the database accepts.
begin;
select * from no_plan();

insert into public.tenant (id, name) values ('f2258000-0000-7000-8000-000000000000', 'Fondos');
insert into public.location (tenant_id, id, name, timezone) values
  ('f2258000-0000-7000-8000-000000000000', 'f2258000-0000-7000-8000-0000000000a1', 'Uno', 'America/Mexico_City');
insert into public.app_user (id, name) values ('f2258000-0000-7000-8000-00000000000e', 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  ('f2258000-0000-7000-8000-0000000000d1', 'f2258000-0000-7000-8000-000000000000', 'f2258000-0000-7000-8000-0000000000a1',
   'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('d2258'::bytea), 'hex'), 'f2258000-0000-7000-8000-00000000000e');

-- One correction as the merge returns it: Marisol set the float to `amount` centavos.
create function pg_temp.fix(n int, amount bigint, flags jsonb default '[]', at_ text default '2026-12-03T14:05:00-06:00')
returns jsonb language sql as $$
  select jsonb_build_object(
    'id', format('f2258000-0000-7000-8000-%s', lpad(n::text, 12, '0')), 'at', at_,
    'by', 'f2258000-0000-7000-8000-0000000000b2', 'opening_float', amount, 'reason', 'Error de captura',
    'authorized_by', null, 'authorization_proof', null, 'flags', flags) $$;
-- An open shift opened with $50.00, with `fixes` (a null leaves the key out: an older app).
create function pg_temp.open(fixes jsonb, opening bigint default 5000) returns jsonb
language sql as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', 'f2258000-0000-7000-8000-00000000c001', 'location_id', 'f2258000-0000-7000-8000-0000000000a1',
    'device_id', 'f2258000-0000-7000-8000-0000000000d1', 'business_date', '2026-12-03',
    'opened_at', '2026-12-03T14:00:00-06:00', 'opened_by', 'f2258000-0000-7000-8000-0000000000b1',
    'opening_float', opening, 'status', 'open', 'updated_at', '2026-12-03T14:06:00-06:00',
    'flags', '["float_corrected"]'::jsonb, 'float_corrections', fixes)) $$;
create function pg_temp.attempt(stmt text) returns text language plpgsql as $$
begin
  execute stmt;
  return 'OK';
exception when others then
  return 'ERR ' || sqlstate;
end $$;
create function pg_temp.doc() returns jsonb language sql as $$
  select app.pos_shift_document('f2258000-0000-7000-8000-000000000000', 'f2258000-0000-7000-8000-00000000c001') $$;

select ok('float_corrected' = any (app.sync_flags()), 'float_corrected is a flag the database accepts');

select lives_ok($$select app.pos_push_write_shift('f2258000-0000-7000-8000-0000000000d1',
                  pg_temp.open(jsonb_build_array(pg_temp.fix(1, 50000))))$$,
                'a shift with a correction is written');
-- (the fixture strips null keys: an older app's spelling of "no manager")
select is(pg_temp.doc() -> 'float_corrections', jsonb_strip_nulls(jsonb_build_array(pg_temp.fix(1, 50000))),
          'and the document gives it back as pushed');
select is((pg_temp.doc() ->> 'opening_float')::bigint, 5000::bigint, 'the shift''s own float stays as opened');
select is(pg_temp.doc() -> 'flags', '["float_corrected"]'::jsonb, 'with the flag the push worked out');

select lives_ok($$select app.pos_push_write_shift('f2258000-0000-7000-8000-0000000000d1',
                  pg_temp.open(jsonb_build_array(pg_temp.fix(1, 50000),
                                                 pg_temp.fix(2, 0, '["permission_missing"]', '2026-12-03T14:07:00-06:00'))))$$,
                'a new correction is added beside the held one');
select is(jsonb_array_length(pg_temp.doc() -> 'float_corrections'), 2, 'both are kept');
select lives_ok($$select app.pos_push_write_shift('f2258000-0000-7000-8000-0000000000d1',
                  pg_temp.open(jsonb_build_array(
                    jsonb_set(pg_temp.fix(1, 50000), '{at}', '"2026-12-03T20:05:00Z"'),
                    jsonb_set(pg_temp.fix(2, 0, '["permission_missing"]', '2026-12-03T14:07:00-06:00'),
                              '{reason}', '"Error de ****"'))))$$,
                'an instant in another spelling of the same moment, or a reason masked more, is no change');

select is(pg_temp.attempt($$select app.pos_push_write_shift('f2258000-0000-7000-8000-0000000000d1',
                            pg_temp.open(jsonb_build_array(pg_temp.fix(1, 50000))))$$),
          'ERR 42501', 'a write that drops a held correction is refused');
select is(pg_temp.attempt($$select app.pos_push_write_shift('f2258000-0000-7000-8000-0000000000d1',
                            pg_temp.open('[]'::jsonb))$$),
          'ERR 42501', 'so is one with none');
select is(pg_temp.attempt($$select app.pos_push_write_shift('f2258000-0000-7000-8000-0000000000d1',
                            pg_temp.open(null))$$),
          'ERR 42501', 'and one from an older app, with no list at all (the merge keeps them)');
select is(pg_temp.attempt($$select app.pos_push_write_shift('f2258000-0000-7000-8000-0000000000d1',
                            pg_temp.open(jsonb_build_array(pg_temp.fix(1, 90000),
                              pg_temp.fix(2, 0, '["permission_missing"]', '2026-12-03T14:07:00-06:00'))))$$),
          'ERR 42501', 'a write that changes a held correction''s float is refused');
select is(pg_temp.attempt($$select app.pos_push_write_shift('f2258000-0000-7000-8000-0000000000d1',
                            pg_temp.open(jsonb_build_array(pg_temp.fix(1, 50000),
                              pg_temp.fix(2, 0, '[]', '2026-12-03T14:07:00-06:00'))))$$),
          'ERR 42501', 'or its flags');
select is(jsonb_array_length(pg_temp.doc() -> 'float_corrections'), 2, 'the held ones are still there');

select lives_ok($$select app.pos_push_write_shift('f2258000-0000-7000-8000-0000000000d1',
                  pg_temp.open(pg_temp.doc() -> 'float_corrections', 90000))$$,
                'a write with another opening float goes through');
select is((pg_temp.doc() ->> 'opening_float')::bigint, 5000::bigint, 'and leaves the shift''s own float as opened');
select is(pg_temp.attempt($$update public.pos_shift set opening_float = 50000
                            where id = 'f2258000-0000-7000-8000-00000000c001'$$),
          'ERR 42501', 'nothing changes the shift''s own float');

select is(pg_temp.attempt($$update public.pos_shift
                            set float_corrections = (select jsonb_agg(pg_temp.fix(n, 100 * n)) from generate_series(1, 21) n)
                            where id = 'f2258000-0000-7000-8000-00000000c001'$$),
          'ERR 23514', 'at most 20 corrections');
select is(pg_temp.attempt($$update public.pos_shift set float_corrections = '{}'
                            where id = 'f2258000-0000-7000-8000-00000000c001'$$),
          'ERR 23514', 'and a list');

select * from finish();
rollback;
