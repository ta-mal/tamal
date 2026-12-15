-- TM-879: the device outbox the latest pull reported (guest QR checkout's freshness gate).
begin;
select plan(12);

select has_column('public', 'pos_device', 'outbox_count', 'the count the latest pull said');
select has_column('public', 'pos_device', 'outbox_oldest_at', 'the oldest waiting document');
select has_column('public', 'pos_device', 'outbox_reported_at', 'when the pull was taken');
select col_has_check('public', 'pos_device', 'outbox_count', 'a count is never negative');
select ok(
  has_column_privilege('authenticated', 'public.pos_device', 'outbox_count', 'select'),
  'a signed-in account reads the count (the same policies as the device row)'
);
select ok(
  not has_column_privilege('authenticated', 'public.pos_device', 'outbox_reported_at', 'update'),
  'nor write when it was reported'
);
select ok(
  has_column_privilege('service_role', 'public.pos_device', 'outbox_count', 'update'),
  'the backend keeps it'
);

-- TM-904: the gate's read
select has_function('app', 'pos_device_outbox_is_fresh', array['uuid', 'interval'], 'the gate reads it');
select ok(
  has_function_privilege('service_role', 'app.pos_device_outbox_is_fresh(uuid, interval)', 'execute')
  and not has_function_privilege('authenticated', 'app.pos_device_outbox_is_fresh(uuid, interval)', 'execute')
  and not has_function_privilege('anon', 'app.pos_device_outbox_is_fresh(uuid, interval)', 'execute'),
  'only the backend asks'
);
select is(app.pos_device_outbox_is_fresh('f3000000-0000-7000-8000-0000000000ff', interval '90 seconds'),
  false, 'a device that is not there is not fresh');

-- TM-911: the push's early clearing
select has_function('app', 'pos_forget_outbox_report', array['uuid', 'text'], 'a push empties the report with it');
select ok(
  has_function_privilege('service_role', 'app.pos_forget_outbox_report(uuid, text)', 'execute')
  and not has_function_privilege('authenticated', 'app.pos_forget_outbox_report(uuid, text)', 'execute')
  and not has_function_privilege('anon', 'app.pos_forget_outbox_report(uuid, text)', 'execute'),
  'only the backend empties it'
);

select * from finish();
rollback;
