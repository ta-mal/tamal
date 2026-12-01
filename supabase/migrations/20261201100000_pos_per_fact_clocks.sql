-- TM-246: the POS tables follow contract v0.2 (docs/tamal/03-api-contract.md section 5.1).
--
-- Contract v0 merged an order with one clock (`updated_at`), which is unsound with three or more
-- devices. In v0.2 an order merges the same whatever the order of arrival:
-- 1. Every fact that can change has its own clock (`Order.changed_at`, `OrderLine.changed_at`):
--    new *_changed_at columns. Null means "as created", older than any change.
-- 2. A fact that is set once (a line's sent_at and void, a payment's reversal, a shift's close)
--    keeps the EARLIEST one, and the earliest can arrive later. So these are no longer write-once
--    here: a stored one can be replaced by one that is not later, and can never be cleared.
-- 3. What never changes is refused by a trigger, now also for an order's header and a check's
--    label ("the tables are append-only for these").
-- 4. A check the last split leaves out stays while something points at it: pos_check.in_split.
-- 5. Two new flags (duplicate_folio, sync_conflict), flags on cash movements, and the flags
--    columns only take values of tamal_contracts.pos.SyncFlag.

-- Guards ---------------------------------------------------------------------------------------
-- Same trigger arguments as before (20261201090100):
--   1      columns that may change at any time, comma-separated ('' for none)
--   2..n   'instant:col,col,...': a group that is set once and whose earliest version stands.
--          `instant` is the timestamptz column that dates it. Its columns may change while the
--          stored instant is null (first write), or when the new instant is not null and not
--          later than the stored one (an earlier version replaces it; at the same instant the
--          merge picks one). A later version, or clearing it, raises 42501.
-- updated_at and version always may change. A change to any other column raises 42501.
create or replace function app.guard_fact_update() returns trigger
language plpgsql set search_path = ''
as $$
declare
  o constant jsonb := to_jsonb(old);
  n constant jsonb := to_jsonb(new);
  allowed text[] := array['updated_at', 'version'] || string_to_array(tg_argv[0], ',');
  earliest text[] := '{}';
  instant text;
  cols text[];
  col text;
begin
  for i in 1 .. tg_nargs - 1 loop
    instant := split_part(tg_argv[i], ':', 1);
    cols := string_to_array(split_part(tg_argv[i], ':', 2), ',');
    if jsonb_typeof(o -> instant) = 'null'
       or (jsonb_typeof(n -> instant) <> 'null'
           and (n ->> instant)::timestamptz <= (o ->> instant)::timestamptz) then
      allowed := allowed || cols;
    else
      earliest := earliest || cols;
    end if;
  end loop;
  select k into col from jsonb_object_keys(n) k
  where (o -> k) is distinct from (n -> k) and not (k = any (allowed))
  order by k collate "C" limit 1;
  if col = any (earliest) then
    raise exception '%.% is kept: only an earlier one replaces it, and it is never cleared', tg_table_name, col
      using errcode = '42501';
  elsif col is not null then
    raise exception '%.% cannot change once written', tg_table_name, col using errcode = '42501';
  end if;
  return new;
end
$$;

-- BEFORE UPDATE guard for tables where most columns change and a few never do. Trigger
-- arguments: the columns that are fixed when the row is written.
create function app.guard_fixed_columns() returns trigger
language plpgsql set search_path = ''
as $$
declare
  o constant jsonb := to_jsonb(old);
  n constant jsonb := to_jsonb(new);
  col text;
begin
  select c into col from unnest(tg_argv) c
  where (o -> c) is distinct from (n -> c)
  order by c collate "C" limit 1;
  if col is not null then
    raise exception '%.% cannot change once written', tg_table_name, col using errcode = '42501';
  end if;
  return new;
end
$$;

-- Flags ----------------------------------------------------------------------------------------
-- The values of tamal_contracts.pos.SyncFlag. A CHECK cannot hold the list in one place for
-- three tables, so it lives in a helper (as app.is_closed_weekdays). A new flag is a new
-- migration that replaces this function; a pytest fails while the contract has one it lacks.
create function app.is_sync_flags(flags text[]) returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(flags <@ array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict'], false)
$$;
grant execute on function app.is_sync_flags(text[]) to service_role;

-- Orders ---------------------------------------------------------------------------------------
-- The clocks of Order.changed_at: the device's time at the last change of that one fact. The
-- later clock wins, fact by fact; client_updated_at decides nothing any more.
alter table public.pos_order
  add column table_changed_at timestamptz,
  add column guests_changed_at timestamptz,
  add column assigned_to_changed_at timestamptz,
  add column note_changed_at timestamptz,
  add column channel_changed_at timestamptz,
  add column discount_changed_at timestamptz,
  add column split_changed_at timestamptz,
  add constraint pos_order_flags_known check (app.is_sync_flags(flags));
-- table_changed_at dates table_id and table_label; split_changed_at dates split_mode and which
-- checks are in the split, with their numbers.

-- An order's header never changes. business_date is decided on the first push, when the server
-- may adjust it. A second version from a broken client is not stored: the first one stays.
create trigger guard_fixed_columns before update on public.pos_order
  for each row execute function app.guard_fixed_columns(
    'location_id', 'business_date', 'folio', 'opened_at', 'opened_by', 'device_id');

-- Checks ---------------------------------------------------------------------------------------
-- in_split false: the split that was written last does not include this check, but a line, a
-- payment or an invoice still points at it, so it stays (with the next free seq) until nothing
-- does. status, equal_part, in_split and the amounts are the server's. The label is fixed.
alter table public.pos_check
  add column in_split boolean not null default true;
create trigger guard_fixed_columns before update on public.pos_check
  for each row execute function app.guard_fixed_columns('location_id', 'order_id', 'label');

-- Lines ----------------------------------------------------------------------------------------
-- The clocks of OrderLine.changed_at: check_changed_at dates check_id, discount_changed_at
-- dates discount (removing a discount moves it too).
alter table public.pos_order_line
  add column check_changed_at timestamptz,
  add column discount_changed_at timestamptz;
drop trigger guard_fact_update on public.pos_order_line;
create trigger guard_fact_update before update on public.pos_order_line
  for each row execute function app.guard_fact_update(
    'check_id,check_changed_at,discount,discount_changed_at,gross,discount_total,net,tax',
    'sent_at:sent_at',
    'void_at:void_at,void_by,void_authorized_by,void_reason_code,void_note,void_was_prepared');

-- Payments and shifts: their triggers keep their arguments (the reversal group dated by
-- reversal_at, the close group dated by closed_at) and take the new meaning from the function
-- above: the earliest reversal and the earliest close stand.

-- Shifts and cash --------------------------------------------------------------------------------
alter table public.pos_shift
  add constraint pos_shift_flags_known check (app.is_sync_flags(flags));

-- A cash movement is not merged: the first version of an id is the one, with the flags it got
-- when it arrived (clock_skew, shift_closed). The table stays append-only.
alter table public.pos_cash_movement
  add column flags text[] not null default '{}',
  add constraint pos_cash_movement_flags_known check (app.is_sync_flags(flags));
select app.tag('public.pos_cash_movement', 'values=tamal_contracts.pos.SyncFlag', array['flags']);
