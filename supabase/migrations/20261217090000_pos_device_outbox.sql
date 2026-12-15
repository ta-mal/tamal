-- TM-879: what a device's latest pull said of its outbox (contract section 9, the guest QR
-- checkout's freshness gate). The checkout story reads these: a device is fresh when it pulled
-- recently (`outbox_reported_at`) and its outbox was empty then (`outbox_count = 0`). A pull that
-- sends no count (an older app) leaves `outbox_count` null: never fresh.
-- Written only by the backend (`pull`). Nothing secret: a signed-in account reads them like the
-- rest of the device row (the same policies), and never writes them (no update grant).
alter table public.pos_device
  add column outbox_count int check (outbox_count is null or outbox_count >= 0),
  add column outbox_oldest_at timestamptz,
  add column outbox_reported_at timestamptz;
grant select (outbox_count, outbox_oldest_at, outbox_reported_at)
  on public.pos_device to authenticated;

comment on column public.pos_device.outbox_count is
  'Documents waiting in the device outbox as its latest pull said; null: the pull did not say.';
comment on column public.pos_device.outbox_oldest_at is
  'When the oldest of them was made, as the latest pull said; null when none waits or unsaid.';
comment on column public.pos_device.outbox_reported_at is
  'When the server took the latest pull of this device (the clock of outbox_count).';
