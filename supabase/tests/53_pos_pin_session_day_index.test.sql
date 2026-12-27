-- #1743. Layer: schema. "Who works today" (`GET /v1/locations/{id}/staff-today`) reads a location's
-- PIN sessions of one business day, so it walks an index on (tenant_id, location_id, started_at),
-- not the location's whole history; the old (tenant_id, location_id) index, a prefix of it, is gone.
begin;
select plan(2);

select has_index('public', 'pos_pin_session', 'pos_pin_session_day_idx',
                 array['tenant_id', 'location_id', 'started_at'],
                 'a location''s PIN sessions of a day are found by tenant, location and start');
select hasnt_index('public', 'pos_pin_session', 'pos_pin_session_location_idx',
                   'the (tenant_id, location_id) index it covers is dropped');

select * from finish();
rollback;
