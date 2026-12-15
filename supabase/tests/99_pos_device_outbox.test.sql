-- TM-879: the device outbox the latest pull reported (guest QR checkout's freshness gate).
begin;
select plan(7);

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

select * from finish();
rollback;
