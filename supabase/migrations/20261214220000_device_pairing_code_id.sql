-- TM-653 (#653, contract v0.31.0): which QR made which tablet.
--
-- `pos_device.pairing_code_id` is the id of the pairing QR (public.device_pairing_code.id) the
-- device was last paired with; GET /v1/devices shows it as `Device.pairing_code_id` so the
-- manager's phone matches the QR on screen to the tablet that appeared by id, not by name and place.
-- The id is not the token (that is only stored as a hash) and pairs no one.
--
-- No foreign key: spent codes are deleted a day later (app.create_pairing_code) and the device
-- keeps the id it was paired with.
--
-- app.pair_device is not touched. Spending a code sets device_pairing_code.device_id once (a new
-- device, or an un-paired one paired again); that update copies the code's id to the device. A
-- repeat of the same pairing (a lost answer) updates nothing, so nothing changes there.

alter table public.pos_device add column pairing_code_id uuid;
grant select (pairing_code_id) on public.pos_device to authenticated;

-- Devices already paired: the code that spent for them last.
update public.pos_device d set pairing_code_id = (
  select c.id from public.device_pairing_code c
  where c.tenant_id = d.tenant_id and c.device_id = d.id
  order by c.used_at desc nulls last, c.id desc limit 1
);

create function app.device_gets_its_pairing_code() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.pos_device d set pairing_code_id = new.id
  where d.tenant_id = new.tenant_id and d.id = new.device_id;
  return null;
end
$$;
revoke all on function app.device_gets_its_pairing_code() from public;

create trigger device_gets_its_pairing_code
  after update of device_id on public.device_pairing_code
  for each row when (old.device_id is null and new.device_id is not null)
  execute function app.device_gets_its_pairing_code();
