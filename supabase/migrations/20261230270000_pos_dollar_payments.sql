-- TM-2105 (proposed, recommended default; contract Payment.usd, ShiftClose.counted_usd and
-- expected_usd, PosSettings.dollar_rate, SyncFlag.dollar_rate_mismatch): US dollar payments.
--
-- 1. `pos_payment.usd_amount` (US cents received, integer) and `usd_rate` (pesos per US dollar the
--    device used, up to 4 decimals, below 10000): the contract's `Payment.usd`. Both or neither,
--    only on a cash payment with a `tendered` (the dollars' peso value, so `tendered = amount + tip +
--    change` holds as for any cash; change is in pesos). Set once with the payment: neither is in
--    guard_fact_update's changeable list, and a later push never rewrites them. A payment whose
--    rate or peso value does not match is stored as it came and flagged (point 4), never refused.
-- 2. `public.pos_dollar_rate`: each dollar rate a manager sets for a location's business day, a
--    new row each time (append-only: never edited, never deleted; the backend may only read and
--    insert, as pos_cash_movement); `rate` null turns dollars off
--    for the rest of that day. `set_at` is the server's clock. `set_by` has no foreign key: it is
--    the manager the API names (an account user or a PIN session's staff). Class L, read with
--    reports.read. Each row is a `settings` change for its location, so a pull brings the latest
--    one in `PosSettings.dollar_rate` (as `sync_card_terminal`).
-- 3. `pos_shift.close_counted_usd` (US cents the closer counted; null: not counted, a close from
--    before TM-2105) and `close_expected_usd` (as the device computed it; read as 0 when absent):
--    `ShiftClose.counted_usd` and `expected_usd`. Only on a closed shift; they change only with the
--    close, like counted_cash.
-- 4. `app.sync_flags()` gains 'dollar_rate_mismatch', built from the function's current list so
--    flags other migrations added stay.
-- 5. The functions below are their latest definitions with small changes made on the text the
--    database holds (`pg_get_functiondef`), so nothing else in them can drift; each change raises
--    if its anchor is not found exactly once:
--    - `app.pos_order_document` answers `usd: {amount, rate}` (rate as a decimal string) or null;
--    - `app.pos_push_write_order` stores the dollars with a new payment (never changed later);
--    - `app.pos_shift_close_value` answers `counted_usd` and `expected_usd` in the close;
--    - `app.pos_push_write_shift` stores them with the close;
--    - the guard of pos_shift lets them change with the close only.
-- New unit tags: 'unit=us_cents' (bigint) and 'unit=pesos_per_usd' (numeric(8,4)).

-- 1. The payment's dollars ---------------------------------------------------------------------------

alter table public.pos_payment
  add column usd_amount bigint check (usd_amount > 0),
  add column usd_rate numeric(8, 4) check (usd_rate > 0),
  add constraint pos_payment_usd_complete check (
    (usd_amount is null and usd_rate is null)
    or (usd_amount is not null and usd_rate is not null and method = 'cash' and tendered is not null));
select app.tag('public.pos_payment', 'unit=us_cents', array['usd_amount']);
select app.tag('public.pos_payment', 'unit=pesos_per_usd', array['usd_rate']);

-- 2. The dollar rate history -------------------------------------------------------------------------

create table public.pos_dollar_rate (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  business_date date not null,
  rate numeric(8, 4) check (rate > 0),
  set_at timestamptz not null default now(),
  set_by uuid not null,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
create index pos_dollar_rate_day_idx on public.pos_dollar_rate (tenant_id, location_id, business_date, set_at);
select app.tag('public.pos_dollar_rate', 'unit=pesos_per_usd', array['rate']);
select app.finish_table('public.pos_dollar_rate', 'location', 'location_id');
select app.require_permission('public.pos_dollar_rate', 'reports.read');
create trigger no_row_mutation before update or delete on public.pos_dollar_rate
  for each row execute function app.block_mutation();
create trigger no_truncate before truncate on public.pos_dollar_rate
  for each statement execute function app.block_mutation();
revoke all on public.pos_dollar_rate from service_role;
grant select, insert on public.pos_dollar_rate to service_role;

create function app.sync_dollar_rate_set() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.record_sync_change(new.tenant_id, new.location_id, 'settings', new.tenant_id);
  return null;
end
$$;
create constraint trigger sync_dollar_rate after insert on public.pos_dollar_rate
  deferrable initially deferred
  for each row execute function app.sync_dollar_rate_set();

-- 3. The close's dollars -----------------------------------------------------------------------------

alter table public.pos_shift
  add column close_counted_usd bigint,
  add column close_expected_usd bigint,
  add constraint pos_shift_close_counted_usd
    check (close_counted_usd is null or (status = 'closed' and close_counted_usd >= 0)),
  add constraint pos_shift_close_expected_usd
    check (close_expected_usd is null or (status = 'closed' and close_expected_usd >= 0));
select app.tag('public.pos_shift', 'unit=us_cents', array['close_counted_usd', 'close_expected_usd']);

-- 4. The flag ----------------------------------------------------------------------------------------

do $flags$
declare
  cur constant text[] := app.sync_flags();
begin
  if 'dollar_rate_mismatch' = any (cur) then
    raise exception 'sync_flags: dollar_rate_mismatch is already there';
  end if;
  execute format($f$create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $body$
  select array[%s]
$body$$f$,
    (select string_agg(quote_literal(f), ', ' order by n)
     from unnest(cur || 'dollar_rate_mismatch'::text) with ordinality u(f, n)));
end
$flags$;

-- 5. The functions -----------------------------------------------------------------------------------

do $change$
declare
  src text;
  pat text;
  patches text[][];
  i int;
begin
  -- the payment's dollars in the order's document
  src := pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure);
  pat := '''tendered'', p.tendered, ''change'', p.change,';
  if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
    raise exception 'pos_order_document: the payment''s tendered and change were not found once';
  end if;
  src := replace(src, pat, pat || E'\n        ''usd'', case when p.usd_amount is not null then jsonb_build_object('
                                || '''amount'', p.usd_amount, ''rate'', trim_scale(p.usd_rate)::text) end,');
  execute src;

  -- the payment's dollars as a push stores a new payment (the update of a known one leaves them)
  src := pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure);
  patches := array[
    array['tendered, change,' || E'\n' || '    reference, ',
          'tendered, change, usd_amount, usd_rate,' || E'\n' || '    reference, '],
    array['(j ->> ''tendered'')::bigint, (j ->> ''change'')::bigint, ',
          '(j ->> ''tendered'')::bigint, (j ->> ''change'')::bigint, (j -> ''usd'' ->> ''amount'')::bigint, '
          || '(j -> ''usd'' ->> ''rate'')::numeric, ']];
  for i in 1 .. array_length(patches, 1) loop
    pat := patches[i][1];
    if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
      raise exception 'pos_push_write_order: patch % was not found once', i;
    end if;
    src := replace(src, pat, patches[i][2]);
  end loop;
  execute src;

  -- the close's dollars in the shift's document
  src := pg_get_functiondef('app.pos_shift_close_value(public.pos_shift)'::regprocedure);
  pat := '''authorization_proof'', s.close_authorization_proof)';
  if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
    raise exception 'pos_shift_close_value: the close''s authorization_proof was not found once';
  end if;
  src := replace(src, pat, '''authorization_proof'', s.close_authorization_proof,' || E'\n'
                           || '    ''counted_usd'', s.close_counted_usd, ''expected_usd'', coalesce(s.close_expected_usd, 0))');
  execute src;

  -- the close's dollars as a push stores the close
  src := pg_get_functiondef('app.pos_push_write_shift(uuid, jsonb)'::regprocedure);
  patches := array[
    array['close_authorized_by, close_authorization_proof, flags,',
          'close_authorized_by, close_authorization_proof, close_counted_usd, close_expected_usd, flags,'],
    array['(d -> ''close'' ->> ''authorized_by'')::uuid, d -> ''close'' ->> ''authorization_proof'',',
          '(d -> ''close'' ->> ''authorized_by'')::uuid, d -> ''close'' ->> ''authorization_proof'','
          || ' (d -> ''close'' ->> ''counted_usd'')::bigint, (d -> ''close'' ->> ''expected_usd'')::bigint,'],
    array['close_authorization_proof = excluded.close_authorization_proof,',
          'close_authorization_proof = excluded.close_authorization_proof,'
          || ' close_counted_usd = excluded.close_counted_usd, close_expected_usd = excluded.close_expected_usd,']];
  for i in 1 .. array_length(patches, 1) loop
    pat := patches[i][1];
    if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
      raise exception 'pos_push_write_shift: patch % was not found once', i;
    end if;
    src := replace(src, pat, patches[i][2]);
  end loop;
  execute src;

  -- the guard: the close's dollars change only with the close
  src := pg_get_triggerdef((select t.oid from pg_trigger t
                            where t.tgrelid = 'public.pos_shift'::regclass and t.tgname = 'guard_fact_update'));
  pat := ',close_authorization_proof'')';
  if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
    raise exception 'guard_fact_update on pos_shift: the close group''s end was not found once';
  end if;
  src := replace(src, pat, ',close_authorization_proof,close_counted_usd,close_expected_usd'')');
  drop trigger guard_fact_update on public.pos_shift;
  execute src;
end
$change$;
