-- TM-257: the POS tables follow contract v0.3 (docs/tamal/03-api-contract.md sections 4, 5.5, 5.6).
--
-- 1. What printing lacked: a line's short name, and `gross` on orders and checks.
-- 2. Bounds: every whole number of a POS document that is not money stops at 9,999, and a tax
--    rate is never negative.
-- 3. Sync numbers. A cursor is a place in one sequence per location, and "no change can appear
--    later with a number lower than one already read". app.next_sync_seq already gave numbers to
--    one transaction at a time, but only when the writer called it in the transaction that
--    writes, and wrote the number it got. A number taken on another connection, or written by
--    hand, opened the classic hole: 5 and 6 are taken, 6 commits, a device pulls up to 6, then 5
--    commits and is never seen. Now the database takes the number itself, in the statement that
--    writes the row, so the hole cannot be built from outside:
--      - triggers stamp change_seq on orders, shifts and cash movements, and seq on sync_change,
--        whatever value the writer sent;
--      - a change to any part of an order (a check, a line, a payment, an event) gives the order
--        a new number;
--      - a location's counter never goes back and is never deleted.
--    The row of the counter stays locked until the writer commits (as before), so the next
--    number is only given out once the one before is visible.
-- 4. A change of a location, or of the tenant's settings, is recorded in sync_change by a
--    trigger, so the pull carries it whoever wrote it.

-- Lines ----------------------------------------------------------------------------------------
-- short_name: the item's short name when the line was sold (what a kitchen ticket prints).
-- It is not in the list app.guard_fact_update lets change, so it is fixed like the rest of what
-- a line is: also from null to a value.
alter table public.pos_order_line
  add column short_name text check (char_length(short_name) <= 24),
  drop constraint pos_order_line_seat_check,
  add constraint pos_order_line_seat_check check (seat between 1 and 9999),
  add constraint pos_order_line_tax_rate_check check (tax_rate >= 0);
select app.add_text_checks('public.pos_order_line');

-- Orders and checks ------------------------------------------------------------------------------
-- gross is Totals.gross: total + discount, what it would cost with no discount. Generated, as due.
alter table public.pos_order
  add column gross bigint not null generated always as (total + discount_total) stored,
  drop constraint pos_order_guests_check,
  add constraint pos_order_guests_check check (guests between 1 and 9999),
  drop constraint pos_order_reopen_count_check,
  add constraint pos_order_reopen_count_check check (reopen_count between 0 and 9999);
select app.tag('public.pos_order', 'unit=centavos', array['gross']);

alter table public.pos_check
  add column gross bigint not null generated always as (total + discount_total) stored,
  drop constraint pos_check_seq_check,
  add constraint pos_check_seq_check check (seq between 1 and 9999),
  drop constraint pos_check_equal_part_range,
  add constraint pos_check_equal_part_range check (
    (equal_part is null and equal_parts is null)
    or (equal_part is not null and equal_parts is not null
        and equal_part between 1 and 9999 and equal_parts between 2 and 9999
        and equal_part <= equal_parts));
select app.tag('public.pos_check', 'unit=centavos', array['gross']);

-- Sync numbers -----------------------------------------------------------------------------------
-- The counter of a location only goes up and stays for ever: a counter that went back, or
-- started again at 1, would hand out numbers below ones a device has already read.
create function app.guard_sync_counter() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.last_seq < old.last_seq then
    raise exception 'sync_counter.last_seq never goes back' using errcode = '42501';
  end if;
  if new.location_id is distinct from old.location_id then
    raise exception 'sync_counter.location_id cannot change once written' using errcode = '42501';
  end if;
  return new;
end
$$;
create trigger guard_sync_counter before update on public.sync_counter
  for each row execute function app.guard_sync_counter();
create trigger no_row_delete before delete on public.sync_counter
  for each row execute function app.block_delete();
create trigger no_truncate before truncate on public.sync_counter
  for each statement execute function app.block_delete();

-- The number of the last change of a location that is committed, 0 when it has none. Every
-- change with a number up to this one is visible to whoever reads it, because a number is only
-- given out after the one before is committed. A pull reads it first and answers nothing above it.
create function app.sync_head(p_tenant_id uuid, p_location_id uuid) returns bigint
language sql stable set search_path = ''
as $$
  select coalesce((select c.last_seq from public.sync_counter c
                   where c.tenant_id = p_tenant_id and c.location_id = p_location_id), 0)
$$;

-- Takes the lock of a location's sequence without taking a number, and returns the last number.
-- A push calls it first: the transactions that write one location then run one after another
-- (also their read-merge-write of the same order), and none can wait for a lock the other holds.
create function app.lock_sync(p_tenant_id uuid, p_location_id uuid) returns bigint
language sql set search_path = ''
as $$
  insert into public.sync_counter as c (tenant_id, location_id, last_seq)
  values (p_tenant_id, p_location_id, 0)
  on conflict (tenant_id, location_id) do update set last_seq = c.last_seq
  returning c.last_seq
$$;

grant execute on function app.sync_head(uuid, uuid), app.lock_sync(uuid, uuid) to service_role;

-- BEFORE INSERT OR UPDATE on a document (an order, a shift, a cash movement): its change_seq is
-- the location's next number, taken here. What the writer sent is not looked at. The trigger is
-- named to run last, after the guards and touch_row: a refused write takes no lock.
create function app.touch_sync() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.change_seq := app.next_sync_seq(new.tenant_id, new.location_id);
  return new;
end
$$;
create trigger touch_sync before insert or update on public.pos_order
  for each row execute function app.touch_sync();
create trigger touch_sync before insert or update on public.pos_shift
  for each row execute function app.touch_sync();
create trigger touch_sync before insert on public.pos_cash_movement
  for each row execute function app.touch_sync();

-- AFTER a statement that inserted, updated or deleted parts of orders: each of those orders
-- changed, so each gets a new number (the update fires touch_sync above). The pull sends an
-- order whole, so one number for the document is enough. A statement that also wrote the order
-- costs one number more; numbers are not scarce.
create function app.touch_sync_order() returns trigger
language plpgsql set search_path = ''
as $$
begin
  update public.pos_order o set change_seq = o.change_seq
  where (o.tenant_id, o.id) in (select c.tenant_id, c.order_id from changed_rows c);
  return null;
end
$$;
create trigger touch_sync_order_ins after insert on public.pos_check
  referencing new table as changed_rows for each statement execute function app.touch_sync_order();
create trigger touch_sync_order_upd after update on public.pos_check
  referencing new table as changed_rows for each statement execute function app.touch_sync_order();
create trigger touch_sync_order_del after delete on public.pos_check
  referencing old table as changed_rows for each statement execute function app.touch_sync_order();
create trigger touch_sync_order_ins after insert on public.pos_order_line
  referencing new table as changed_rows for each statement execute function app.touch_sync_order();
create trigger touch_sync_order_upd after update on public.pos_order_line
  referencing new table as changed_rows for each statement execute function app.touch_sync_order();
create trigger touch_sync_order_ins after insert on public.pos_payment
  referencing new table as changed_rows for each statement execute function app.touch_sync_order();
create trigger touch_sync_order_upd after update on public.pos_payment
  referencing new table as changed_rows for each statement execute function app.touch_sync_order();
create trigger touch_sync_order_ins after insert on public.pos_order_event
  referencing new table as changed_rows for each statement execute function app.touch_sync_order();

-- sync_change: the number is taken when the row is written, and a row never changes (the backend
-- may still delete old rows).
create function app.touch_sync_change() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.seq := app.next_sync_seq(new.tenant_id, new.location_id);
  return new;
end
$$;
create trigger touch_sync before insert on public.sync_change
  for each row execute function app.touch_sync_change();
create trigger guard_fixed_columns before update on public.sync_change
  for each row execute function app.guard_fixed_columns(
    'tenant_id', 'location_id', 'seq', 'entity_type', 'entity_id', 'deleted', 'at');

-- Same arguments and meaning as before; the number now comes from the trigger above.
create or replace function app.record_sync_change(
  p_tenant_id uuid, p_location_id uuid, p_entity_type text, p_entity_id uuid, p_deleted boolean default false
) returns void
language plpgsql set search_path = ''
as $$
declare
  loc uuid;
begin
  for loc in
    select l.id from public.location l
    where l.tenant_id = p_tenant_id and (p_location_id is null or l.id = p_location_id)
    order by l.id
  loop
    insert into public.sync_change (tenant_id, location_id, entity_type, entity_id, deleted)
    values (p_tenant_id, loc, p_entity_type, p_entity_id, p_deleted);
  end loop;
  if not found and p_location_id is not null then
    raise exception 'location % not found in tenant %', p_location_id, p_tenant_id using errcode = 'P0002';
  end if;
end
$$;

-- The location and the settings ----------------------------------------------------------------
-- A device keeps a copy of its location (tamal_contracts.identity.Location) and of the settings
-- it sells with (PosSettings). Whoever changes them (the back office, an approved change, an
-- admin script), the change is recorded here, so no writer can forget it.
create function app.sync_location_changed() returns trigger
language plpgsql set search_path = ''
as $$
begin
  perform app.record_sync_change(new.tenant_id, new.id, 'location', new.id);
  return null;
end
$$;
-- The columns the contract's Location carries. sr_version and sr_edition are not among them.
create trigger sync_location_changed after update on public.location
  for each row
  when (old.name is distinct from new.name or old.timezone is distinct from new.timezone
        or old.address is distinct from new.address
        or old.business_day_cutoff is distinct from new.business_day_cutoff
        or old.closed_weekdays is distinct from new.closed_weekdays
        or old.receipt is distinct from new.receipt)
  execute function app.sync_location_changed();

-- The settings are tenant-level: one row per location of the tenant, entity_id = the tenant.
-- Any change of tenant.settings is recorded; a key no device reads costs one small pull.
create function app.sync_settings_changed() returns trigger
language plpgsql set search_path = ''
as $$
begin
  perform app.record_sync_change(new.id, null, 'settings', new.id);
  return null;
end
$$;
create trigger sync_settings_changed after update on public.tenant
  for each row when (old.settings is distinct from new.settings)
  execute function app.sync_settings_changed();

-- Flags ----------------------------------------------------------------------------------------
-- The list app.is_sync_flags checks, as a value, so a test can compare it with the contract's
-- SyncFlag in both directions (until now only "the database accepts every flag of the contract"
-- could be asked). A new flag is still a migration: it replaces this function.
create function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $$
  select array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict']
$$;
grant execute on function app.sync_flags() to service_role;

create or replace function app.is_sync_flags(flags text[]) returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(flags <@ app.sync_flags(), false)
$$;
