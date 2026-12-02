-- TM-265: the POS tables follow contract v0.4 (docs/tamal/03-api-contract.md sections 5.1 rule
-- 10, 5.7 and 5.8), and the three stores the contract left to the endpoints get their tables.
--
-- 1. Lines: replaces_line_id (what the line is: fixed) and superseded_by (computed by the server
--    on every merge, like an amount).
-- 2. Who did it on a shared device: an authorization proof beside every authorized_by, PIN
--    sessions as documents, the flag identity_unverified, and a PIN session's shorter list of
--    permissions in the policies.
-- 3. Pairing: a code remembers the device that used it, so the same device can pair again; wrong
--    codes are counted per address and for all addresses together.
-- 4. PIN session tokens, and push keys with the answer they stand for.
-- 5. Secrets at rest (docs/tamal/02-data-model.md section 3.6). The database keeps no secret a
--    reader could use by itself: a device token and a session token only as SHA-256 hashes, a
--    pairing code and a PIN lookup only as keyed hashes, a pin key only sealed, and of a device's
--    verifier key nothing but the salt it is derived from. The key of all of it is one server
--    secret that is never in the database.

-- Flags ----------------------------------------------------------------------------------------
-- identity_unverified: nothing proves that the person named typed their PIN (section 5.7).
create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $$
  select array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict',
    'identity_unverified']
$$;

-- Permissions of a PIN session -------------------------------------------------------------------
-- What a PIN typed on a shared tablet never opens, whatever the person's role
-- (tamal_contracts.permissions.PIN_SESSION_EXCLUDED_PERMISSIONS; a pytest compares the two).
create function app.pin_session_excluded_permissions() returns text[]
language sql immutable set search_path = ''
as $$
  select array['staff.manage', 'devices.manage', 'settings.manage', 'finance.read', 'finance.write']
$$;

-- The claim `session` says how the person came in: 'account' (their own login) or 'pin' (a PIN
-- session's token). Those five permissions need the claim to say 'account': a PIN session, an
-- absent claim and any other value do not hold them (fail-closed, like the other claims).
create or replace function app.has_permission(perm text) returns boolean
language sql stable set search_path = ''
as $$
  select coalesce(
    perm = any (app.role_permissions(auth.jwt() ->> 'app_role'))
    and (perm <> all (app.pin_session_excluded_permissions())
         or (auth.jwt() ->> 'session') = 'account'),
    false)
$$;

grant execute on function app.pin_session_excluded_permissions() to authenticated, service_role;

-- Lines ----------------------------------------------------------------------------------------
-- replaces_line_id: the line this one was made to replace, as the device sent it (it may name a
--   line the order does not have: then this is an ordinary line). Fixed like the rest of what a
--   line is, also from null to a value.
-- superseded_by: the line of its family that counts in its place. The server works it out again
--   on every merge, so it changes, to a value and back to null. It always names a line of the
--   same order; the key is checked at commit, so the lines of a push can be written in any order.
-- void_authorization_proof: what shows that void_authorized_by typed their PIN for this void.
alter table public.pos_order_line
  add column replaces_line_id uuid,
  add column superseded_by uuid,
  add column void_authorization_proof text check (void_authorization_proof ~ '^[A-Za-z0-9+/]{43}=$'),
  add constraint pos_order_line_order_key unique (tenant_id, id, order_id),
  add constraint pos_order_line_superseded_by_other check (superseded_by <> id),
  add constraint pos_order_line_superseded_by_fkey foreign key (tenant_id, superseded_by, order_id)
    references public.pos_order_line (tenant_id, id, order_id) on delete restrict
    deferrable initially deferred,
  drop constraint pos_order_line_void_complete,
  add constraint pos_order_line_void_complete check (
    (void_at is null and num_nonnulls(void_by, void_authorized_by, void_authorization_proof,
                                      void_reason_code, void_note, void_was_prepared) = 0)
    or (void_at is not null and void_by is not null and void_reason_code is not null
        and void_was_prepared is not null));
create index pos_order_line_superseded_by_idx on public.pos_order_line (tenant_id, superseded_by);
create index pos_order_line_replaces_idx on public.pos_order_line (tenant_id, replaces_line_id);
select app.add_text_checks('public.pos_order_line');
drop trigger guard_fact_update on public.pos_order_line;
create trigger guard_fact_update before update on public.pos_order_line
  for each row execute function app.guard_fact_update(
    'check_id,check_changed_at,discount,discount_changed_at,gross,discount_total,net,tax,superseded_by',
    'sent_at:sent_at',
    'void_at:void_at,void_by,void_authorized_by,void_authorization_proof,void_reason_code,void_note,void_was_prepared');

-- Payments, events, cash movements: the proof travels with the authorization it proves -------------
alter table public.pos_payment
  add column reversal_authorization_proof text
    check (reversal_authorization_proof ~ '^[A-Za-z0-9+/]{43}=$'),
  drop constraint pos_payment_reversal_complete,
  add constraint pos_payment_reversal_complete check (
    (reversal_at is null and num_nonnulls(reversal_by, reversal_authorized_by, reversal_authorization_proof,
                                          reversal_reason_code, reversal_note) = 0)
    or (reversal_at is not null and reversal_by is not null and reversal_reason_code is not null));
select app.add_text_checks('public.pos_payment');
drop trigger guard_fact_update on public.pos_payment;
create trigger guard_fact_update before update on public.pos_payment
  for each row execute function app.guard_fact_update(
    '',
    'reversal_at:reversal_at,reversal_by,reversal_authorized_by,reversal_authorization_proof,reversal_reason_code,reversal_note');

alter table public.pos_order_event
  add column authorization_proof text check (authorization_proof ~ '^[A-Za-z0-9+/]{43}=$');
select app.add_text_checks('public.pos_order_event');

alter table public.pos_cash_movement
  add column authorization_proof text check (authorization_proof ~ '^[A-Za-z0-9+/]{43}=$');
select app.add_text_checks('public.pos_cash_movement');

-- People and their PINs ----------------------------------------------------------------------------
-- pin_hash becomes pin_key_sealed. The server no longer keeps a verifier: it keeps the pin key
-- (PBKDF2 of the PIN), because it makes a verifier for each device and checks proofs with it.
-- A pin key is enough to find a PIN of 4 to 6 digits in seconds, so it is stored sealed: encrypted
-- by the backend with a key derived from the server secret, never as its 32 bytes. A sealed key is
-- longer than the key, and the check holds the column to that. pin_digits is how many digits the
-- PIN has (PinVerifier.digits).
alter table public.staff rename column pin_hash to pin_key_sealed;
alter table public.staff
  add column pin_digits smallint check (pin_digits between 4 and 6),
  add constraint staff_pin_key_is_sealed check (octet_length(pin_key_sealed) between 33 and 255),
  add constraint staff_pin_salt_length check (octet_length(pin_salt) between 16 and 64),
  add constraint staff_pin_iterations_max check (pin_iterations <= 5000000),
  drop constraint staff_pin_complete,
  add constraint staff_pin_complete check (num_nonnulls(pin_salt, pin_key_sealed, pin_iterations, pin_digits) in (0, 4));

-- Devices ----------------------------------------------------------------------------------------
-- A device's verifier key (PairResponse.verifier_key_b64) is not stored. It is
--   HMAC-SHA-256(server secret of version verifier_key_version,
--                'tamal/verifier-key/v1' || device id || verifier_key_salt)
-- so the database keeps the salt and the version, which are useless without the secret. A new
-- pairing writes a new salt (`set verifier_key_salt = default`): a new key. The same code from
-- the same device keeps the salt: the same key again, with a new token.
alter table public.pos_device
  add column verifier_key_salt bytea not null
    default sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()))
    check (octet_length(verifier_key_salt) = 32),
  add column verifier_key_version smallint not null default 1 check (verifier_key_version >= 1);

-- Pairing codes -----------------------------------------------------------------------------------
-- device_id: the device that used the code, set with used_at. Until the code expires that same
-- device can pair with it again (a lost answer), and no other can. A used code therefore stays
-- alive, so every stored code is unique, not only the unused ones: the backend deletes expired
-- codes when it makes a new one, and picks another code when the insert still collides.
-- code_hash is a keyed hash (HMAC-SHA-256 with a key derived from the server secret): six digits
-- under a plain SHA-256 are found in a millisecond by whoever reads the table.
alter table public.device_pairing_code
  add column device_id uuid,
  add constraint device_pairing_code_used_by_device check ((used_at is null) = (device_id is null)),
  add constraint device_pairing_code_device_fkey foreign key (tenant_id, device_id)
    references public.pos_device (tenant_id, id) on delete restrict;
create index device_pairing_code_device_idx on public.device_pairing_code (tenant_id, device_id);
drop index public.device_pairing_code_unused_key;
create unique index device_pairing_code_code_key on public.device_pairing_code (code_hash);
create index device_pairing_code_expires_idx on public.device_pairing_code (expires_at);

-- Wrong pairing codes ------------------------------------------------------------------------------
-- One row per wrong code. A wrong code belongs to no restaurant, so the table has no tenant (as
-- app_user). `address` is a keyed hash of the caller's network address, never the address.
create table public.device_pairing_failure (
  id uuid primary key default app.uuid_v7(),
  address text not null check (address ~ '^[0-9a-f]{64}$'),
  failed_at timestamptz not null default now()
);
create index device_pairing_failure_address_idx on public.device_pairing_failure (address, failed_at);
create index device_pairing_failure_at_idx on public.device_pairing_failure (failed_at);
select app.finish_table('public.device_pairing_failure', 'backend');

-- How many seconds this address must wait before it may try a code: 0 means go. After
-- `p_max` wrong codes in `p_window` from one address it waits until the oldest of them is
-- `p_window` old, also with a right code; after `p_global_max` wrong codes from all addresses
-- together, everyone waits the same way. It takes a lock on the address until the caller
-- commits, so two requests of one address are counted one after the other: call it first, try
-- the code, then call pairing_failed or pairing_succeeded, in one transaction.
create function app.pairing_wait(
  p_address text, p_max int default 5, p_window interval default '10 minutes', p_global_max int default 200
) returns int
language plpgsql set search_path = ''
as $$
declare
  since constant timestamptz := now() - p_window;
  mine int;
  everyone int;
  oldest timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended('tamal/pairing/' || p_address, 0));
  select count(*), min(f.failed_at) into mine, oldest
  from public.device_pairing_failure f where f.address = p_address and f.failed_at > since;
  if mine < p_max then
    select count(*), min(f.failed_at) into everyone, oldest
    from public.device_pairing_failure f where f.failed_at > since;
    if everyone < p_global_max then
      return 0;
    end if;
  end if;
  return greatest(1, ceil(extract(epoch from oldest + p_window - now()))::int);
end
$$;

-- A wrong code from this address. Rows older than a day are of no use to any window: dropped here.
create function app.pairing_failed(p_address text) returns void
language sql set search_path = ''
as $$
  delete from public.device_pairing_failure where failed_at < now() - interval '1 day';
  insert into public.device_pairing_failure (address) values (p_address);
$$;

-- A right code from this address: its wrong ones are forgotten.
create function app.pairing_succeeded(p_address text) returns void
language sql set search_path = ''
as $$
  delete from public.device_pairing_failure where address = p_address;
$$;

grant execute on function app.pairing_wait(text, int, interval, int), app.pairing_failed(text),
  app.pairing_succeeded(text) to service_role;

-- PIN sessions ------------------------------------------------------------------------------------
-- "This person typed their PIN on this device at this instant", with a proof only that PIN on
-- that device could make (tamal_contracts.pos.PinSession). A device pushes it with the work; the
-- server stores it as it came, with the flags it gave it (identity_unverified when the proof does
-- not check: such a session covers nothing). It never changes and no device pulls one: no
-- change_seq. device_id is a real key: a session of another device than the one that pushes is
-- rejected (wrong_device), so the device is always a paired one. staff_id is stored as sent.
create table public.pos_pin_session (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  staff_id uuid not null,
  device_id uuid not null,
  started_at timestamptz not null,
  proof text not null check (proof ~ '^[A-Za-z0-9+/]{43}=$'),
  flags text[] not null default '{}',
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  constraint pos_pin_session_flags_known check (app.is_sync_flags(flags)),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, device_id) references public.pos_device (tenant_id, id) on delete restrict
);
-- "the sessions of this person on this device that cover this instant"
create index pos_pin_session_cover_idx on public.pos_pin_session (tenant_id, device_id, staff_id, started_at);
create index pos_pin_session_location_idx on public.pos_pin_session (tenant_id, location_id);
select app.tag('public.pos_pin_session', 'values=tamal_contracts.pos.SyncFlag', array['flags']);
select app.finish_table('public.pos_pin_session', 'backend');
create trigger no_row_mutation before update or delete on public.pos_pin_session
  for each row execute function app.block_mutation();
create trigger no_truncate before truncate on public.pos_pin_session
  for each statement execute function app.block_mutation();
revoke all on public.pos_pin_session from service_role;
grant select, insert on public.pos_pin_session to service_role;

-- The token a verified PIN session gets for the back office (StaffSession.token): minutes long,
-- random, stored only as its SHA-256. A call with it also checks, every time, that the device is
-- still paired and the person still active there; un-pairing the device ends its tokens because
-- of that check, with no row to update. Expired rows are deleted by the backend.
create table public.pos_session_token (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  pin_session_id uuid not null,
  device_id uuid not null,
  staff_id uuid not null,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  constraint pos_session_token_expires_later check (expires_at > created_at),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, pin_session_id) references public.pos_pin_session (tenant_id, id) on delete restrict,
  foreign key (tenant_id, device_id) references public.pos_device (tenant_id, id) on delete restrict,
  foreign key (tenant_id, staff_id) references public.staff (tenant_id, id) on delete restrict
);
create index pos_session_token_session_idx on public.pos_session_token (tenant_id, pin_session_id);
create index pos_session_token_device_idx on public.pos_session_token (tenant_id, device_id);
create index pos_session_token_staff_idx on public.pos_session_token (tenant_id, staff_id);
create index pos_session_token_location_idx on public.pos_session_token (tenant_id, location_id);
create index pos_session_token_expires_idx on public.pos_session_token (expires_at);
select app.finish_table('public.pos_session_token', 'backend');

-- Push keys ---------------------------------------------------------------------------------------
-- An Idempotency-Key of a push, per device, with what it stood for and the answer it got:
--   key_hash     SHA-256 of the key (a key is any text a device chose; its hash has one size)
--   fingerprint  SHA-256 of the pushed documents without sent_at: the key stands for the documents
--   response     the PushResponse, replayed as it was for the same key and the same fingerprint
-- The same key with another fingerprint is 409 idempotency_conflict. A key is only a saving: a
-- push whose key is forgotten is merged again and changes nothing. So keys are kept 72 hours,
-- enough for a tablet that lost the answer and was switched off over a closed day or two, and
-- the backend deletes them after expires_at.
create table public.pos_push_key (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  device_id uuid not null,
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  response jsonb not null check (jsonb_typeof(response) = 'object'),
  expires_at timestamptz not null default now() + interval '72 hours',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, device_id, key_hash),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, device_id) references public.pos_device (tenant_id, id) on delete restrict
);
create index pos_push_key_location_idx on public.pos_push_key (tenant_id, location_id);
create index pos_push_key_expires_idx on public.pos_push_key (expires_at);
select app.tag('public.pos_push_key', 'shape=tamal_contracts.sync.PushResponse', array['response']);
select app.finish_table('public.pos_push_key', 'backend');
-- What a key stood for and the answer it got never change; a row is only ever deleted.
create trigger guard_fixed_columns before update on public.pos_push_key
  for each row execute function app.guard_fixed_columns(
    'location_id', 'device_id', 'key_hash', 'fingerprint', 'response');
