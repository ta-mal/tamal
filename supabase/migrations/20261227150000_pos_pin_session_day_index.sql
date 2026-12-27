-- #1743 (follow-up of #1736, "caja-con-fondo"): "who works today"
-- (`GET /v1/locations/{id}/staff-today`, asked once a minute by every manager's tablet on Caja)
-- reads a location's PIN sessions of one business day by `started_at`. The only index there was
-- (tenant_id, location_id), so each read walked the location's whole history of sessions. This
-- index answers the day's range; the old one is its prefix, so it goes (one index less to write
-- on every PIN typed). pgTAP `53_pos_pin_session_day_index.test.sql`.
create index pos_pin_session_day_idx on public.pos_pin_session (tenant_id, location_id, started_at);
drop index public.pos_pin_session_location_idx;
