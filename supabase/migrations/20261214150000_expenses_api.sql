-- TM-193: the back office reads and writes expense categories and expenses (`/v1/finance/expense-categories` and
-- `/v1/finance/expenses`), and a cash out of a POS drawer becomes an expense by itself.
--
-- Every function below is a definer for an ACCOUNT session (never a PIN) whose role holds the permission, rechecked against
-- the membership: finance.write to write, finance.read to read (else 42501 = 403). Expenses are class L: a location outside the
-- caller's scope is P0002 = 404, as another tenant's id. One audit row per change.
--
-- Categories (a tenant's own names; unique per tenant, 23505 = 409):
--   app.seed_expense_categories(tenant) gives a tenant the nine defaults: fixed Renta, Luz, Agua, Gas; variable Mantenimiento,
--   Insumos, Limpieza, Otros, "Sin categoría". This migration seeds the tenants there are; the onboarding path
--   (apps/api admin/onboard.py) seeds a new one. A tenant that lacks "Sin categoría" gets it when a cash out needs it.
--   delete_expense_category: 23001 (409, "deactivate it") while an expense or a recurring expense uses it.
-- Expenses:
--   create: category must be an ACTIVE category of the tenant, supplier an active supplier, receipt a file of the tenant
--   (22023, the field in DETAIL). business_date defaults to the location's business day now (app.menu_business_day).
--   payment_method one of app.payment_method. created_by = the account.
--   An expense that came from the drawer (cash_movement_id not null): update takes only category_id and description (another
--   field with another value is 23001 = 409); delete is 23001.
-- The drawer (trigger on public.pos_cash_movement, ours; the POS push code is not touched):
--   cash_out -> one expense (cash_movement_id = the movement): the movement's location, payment_method cash, business_date =
--   app.menu_business_day of created_at_device (the cutoff-aware day it happened, as the sale depletion), description = the note,
--   category = expense_category_id if it is a category of the tenant (active or not), else "Sin categoría".
--   created_by: a drawer expense ALWAYS holds the staff id the movement carries (its created_by); an expense written through the
--   API holds the account's app_user id (docs/tamal/03-api-contract.md, Finance).
--   withdrawal, cash_in: nothing.
--   correction: its amount is the signed effect on the DRAWER (03-api-contract rule 14: expected cash = ... - cash out - withdrawals
--   + corrections), so a positive correction lowers the expense. The expense is RECOMPUTED, never nudged: its amount is the cash
--   out's amount minus the sum of every correction in the chain that leads to it (a correction may correct a correction). The
--   expense is made, changed or deleted to match (<= 0 deletes it; a later correction can bring it back, with the cash out's own
--   category and note). Both orders of arrival work: a cash_out folds in the corrections already stored, and a correction that
--   arrives first finds no cash_out yet and waits for it. A chain deeper than 50 is a WARNING. Both write an audit row (system,
--   channel pos). Anything unexpected is a WARNING and the movement is stored anyway: the block never raises.
--   Category names are up to 120 characters, as the contract's Name.

-- ---------------------------------------------------------------------------------------------------------------------------
alter table public.expense_category
  drop constraint expense_category_name_check,
  add constraint expense_category_name_check check (char_length(name) <= 120);

-- Who may: an account session whose role holds the permission now.
create function app.finance_actor(p_permission text, out tenant_id uuid, out all_locations boolean, out location_ids uuid[])
language plpgsql stable security definer set search_path = ''
as $$
declare
  c record;
  member_role text;
begin
  c := app.api_caller();
  if (auth.jwt() ->> 'session') is distinct from 'account' or not app.has_permission(p_permission) then
    raise exception '% on an account session is needed for the finances', p_permission using errcode = '42501';
  end if;
  select m.role::text, m.all_locations, m.location_ids into member_role, all_locations, location_ids
  from public.membership m where m.tenant_id = c.tenant_id and m.user_id = c.user_id;
  if not found or not p_permission = any (app.role_permissions(member_role)) then
    raise exception 'user % may not use the finances', c.user_id using errcode = '42501';
  end if;
  tenant_id := c.tenant_id;
end
$$;

create function app.finance_lock(p_tenant uuid) returns void
language sql security definer set search_path = ''
as $$ select pg_advisory_xact_lock(hashtextextended('finance:' || p_tenant::text, 0)) $$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- The default categories. Not callable by a client: the migration and the onboarding use it.
create function app.seed_expense_categories(p_tenant uuid) returns void
language sql security definer set search_path = ''
as $$
  insert into public.expense_category (tenant_id, name, kind)
  select p_tenant, d.name, d.kind::app.expense_kind
  from (values ('Renta', 'fixed'), ('Luz', 'fixed'), ('Agua', 'fixed'), ('Gas', 'fixed'),
               ('Mantenimiento', 'variable'), ('Insumos', 'variable'), ('Limpieza', 'variable'),
               ('Otros', 'variable'), ('Sin categoría', 'variable')) d (name, kind)
  on conflict (tenant_id, name) do nothing
$$;

select app.seed_expense_categories(t.id) from public.tenant t;

-- The tenant's "Sin categoría", made when it is not there. Used by the drawer.
create function app.expense_fallback_category(p_tenant uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  cat uuid;
begin
  select c.id into cat from public.expense_category c where c.tenant_id = p_tenant and c.name = 'Sin categoría';
  if cat is null then
    insert into public.expense_category (tenant_id, name, kind) values (p_tenant, 'Sin categoría', 'variable')
    on conflict (tenant_id, name) do nothing;
    select c.id into cat from public.expense_category c where c.tenant_id = p_tenant and c.name = 'Sin categoría';
  end if;
  return cat;
end
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Reads (finance.read). No row: the caller answers 404.
create function app.read_expense_categories(p_id uuid, p_after uuid, p_include_inactive boolean, p_limit int)
returns table (id uuid, name text, kind text, is_active boolean, version int)
language plpgsql stable security definer set search_path = ''
as $$
declare
  w record;
begin
  w := app.finance_actor('finance.read');
  return query
  select c.id, c.name, c.kind::text, c.is_active, c.version
  from public.expense_category c
  where c.tenant_id = w.tenant_id and (p_id is null or c.id = p_id) and c.id > p_after
    and (p_include_inactive or c.is_active or p_id is not null)
  order by c.id limit p_limit;
end
$$;

create function app.read_expenses(p_id uuid, p_after uuid, p_limit int)
returns table (id uuid, location_id uuid, category_id uuid, amount bigint, business_date date, payment_method text,
               description text, supplier_id uuid, receipt_file_id uuid, cash_movement_id uuid, created_by uuid,
               created_at timestamptz, version int)
language plpgsql stable security definer set search_path = ''
as $$
declare
  w record;
begin
  w := app.finance_actor('finance.read');
  return query
  select e.id, e.location_id, e.category_id, e.amount, e.business_date, e.payment_method::text, e.description,
         e.supplier_id, e.receipt_file_id, e.cash_movement_id, e.created_by, e.created_at, e.version
  from public.expense e
  where e.tenant_id = w.tenant_id and (p_id is null or e.id = p_id) and e.id > p_after
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, e.location_id)
  order by e.id limit p_limit;
end
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Categories: writes (finance.write).
create function app.create_expense_category(p_values jsonb, p_request_id text default null, out id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  kept jsonb := jsonb_strip_nulls(p_values);
  kind_ text := coalesce(kept ->> 'kind', 'variable');
begin
  w := app.finance_actor('finance.write');
  perform app.finance_lock(w.tenant_id);
  if kind_ not in ('fixed', 'variable') then
    raise exception 'kind is fixed or variable' using errcode = '22023', detail = 'kind';
  end if;
  insert into public.expense_category (tenant_id, name, kind)
  values (w.tenant_id, app.floor_name(kept, 'name', 120), kind_::app.expense_kind)
  returning expense_category.id into id;
  perform app.api_audit('expense_category.created', 'expense_category', id, null,
                        (select jsonb_build_object('name', x.name, 'kind', x.kind)
                         from public.expense_category x where x.id = create_expense_category.id), p_request_id);
end
$$;

create function app.update_expense_category(
  p_id uuid, p_changes jsonb, p_version int, p_request_id text default null,
  out outcome text, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  c public.expense_category;
  keys constant text[] := array['name', 'kind', 'is_active'];
  key text;
  cur jsonb;
  nw jsonb;
  d record;
begin
  w := app.finance_actor('finance.write');
  if jsonb_typeof(p_changes) is distinct from 'object' then
    raise exception 'the changes are an object' using errcode = '22023';
  end if;
  for key in select jsonb_object_keys(p_changes) loop
    if not (key = any (keys)) then
      raise exception 'field % is not changed here', key using errcode = '22023', detail = key;
    end if;
  end loop;
  perform app.finance_lock(w.tenant_id);
  select * into c from public.expense_category x where x.tenant_id = w.tenant_id and x.id = p_id for update;
  if not found then
    raise exception 'expense category % not found', p_id using errcode = 'P0002';
  end if;
  version := c.version;
  if p_version is not null and p_version <> c.version then
    outcome := 'stale';
    return;
  end if;
  cur := jsonb_build_object('name', c.name, 'kind', c.kind, 'is_active', c.is_active);
  nw := cur;
  if p_changes ? 'name' then
    nw := nw || jsonb_build_object('name', app.floor_name(p_changes, 'name', 120));
  end if;
  if p_changes ? 'kind' then
    if p_changes ->> 'kind' is null or p_changes ->> 'kind' not in ('fixed', 'variable') then
      raise exception 'kind is fixed or variable' using errcode = '22023', detail = 'kind';
    end if;
    nw := nw || jsonb_build_object('kind', p_changes -> 'kind');
  end if;
  if p_changes ? 'is_active' then
    if jsonb_typeof(p_changes -> 'is_active') is distinct from 'boolean' then
      raise exception 'is_active is true or false' using errcode = '22023', detail = 'is_active';
    end if;
    nw := nw || jsonb_build_object('is_active', p_changes -> 'is_active');
  end if;
  d := app.floor_diff(cur, nw);
  if d.now_is = '{}' then
    outcome := 'same';
    return;
  end if;
  update public.expense_category x
  set name = nw ->> 'name', kind = (nw ->> 'kind')::app.expense_kind, is_active = (nw ->> 'is_active')::boolean
  where x.tenant_id = w.tenant_id and x.id = p_id
  returning x.version into version;
  perform app.api_audit('expense_category.updated', 'expense_category', p_id, d.was, d.now_is, p_request_id);
  outcome := 'changed';
end
$$;

-- DELETE: a category with expenses or recurring expenses is 23001 (409): deactivate it instead.
create function app.delete_expense_category(p_id uuid, p_request_id text default null, out changed boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  c public.expense_category;
begin
  w := app.finance_actor('finance.write');
  perform app.finance_lock(w.tenant_id);
  select * into c from public.expense_category x where x.tenant_id = w.tenant_id and x.id = p_id for update;
  if not found then
    raise exception 'expense category % not found', p_id using errcode = 'P0002';
  end if;
  if exists (select 1 from public.expense e where e.tenant_id = w.tenant_id and e.category_id = p_id)
     or exists (select 1 from public.recurring_expense r where r.tenant_id = w.tenant_id and r.category_id = p_id) then
    raise exception 'expense category % has expenses; deactivate it instead', p_id using errcode = '23001';
  end if;
  delete from public.expense_category x where x.tenant_id = w.tenant_id and x.id = p_id;
  changed := true;
  perform app.api_audit('expense_category.deleted', 'expense_category', p_id,
                        jsonb_build_object('name', c.name, 'kind', c.kind, 'is_active', c.is_active), null, p_request_id);
end
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Expenses: writes (finance.write). The same checks for a create and a change.
create function app.expense_check(p_tenant uuid, p_values jsonb, p_present text[]) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if 'category_id' = any (p_present) and not exists (
       select 1 from public.expense_category c
       where c.tenant_id = p_tenant and c.id = (p_values ->> 'category_id')::uuid and c.is_active) then
    raise exception 'no such active category' using errcode = '22023', detail = 'category_id';
  end if;
  if 'supplier_id' = any (p_present) and p_values ->> 'supplier_id' is not null and not exists (
       select 1 from public.supplier s
       where s.tenant_id = p_tenant and s.id = (p_values ->> 'supplier_id')::uuid and s.is_active) then
    raise exception 'no such active supplier' using errcode = '22023', detail = 'supplier_id';
  end if;
  if 'receipt_file_id' = any (p_present) and p_values ->> 'receipt_file_id' is not null and not exists (
       select 1 from public.raw_file f
       where f.tenant_id = p_tenant and f.id = (p_values ->> 'receipt_file_id')::uuid) then
    raise exception 'no such file' using errcode = '22023', detail = 'receipt_file_id';
  end if;
  if 'amount' = any (p_present) and (jsonb_typeof(p_values -> 'amount') is distinct from 'number'
       or (p_values ->> 'amount')::numeric <> trunc((p_values ->> 'amount')::numeric)
       or (p_values ->> 'amount')::numeric <= 0 or (p_values ->> 'amount')::numeric > 1000000000000) then
    raise exception 'amount is a whole number of centavos above 0' using errcode = '22023', detail = 'amount';
  end if;
  if 'payment_method' = any (p_present)
     and (p_values ->> 'payment_method') not in ('cash', 'card', 'transfer', 'voucher', 'other') then
    raise exception 'unknown payment method' using errcode = '22023', detail = 'payment_method';
  end if;
  if 'business_date' = any (p_present) and p_values ->> 'business_date' !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'business_date is a date' using errcode = '22023', detail = 'business_date';
  end if;
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then
  raise exception 'a field is not valid' using errcode = '22023';
end
$$;

create function app.create_expense(p_values jsonb, p_request_id text default null, out id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  c record;
  kept jsonb := jsonb_strip_nulls(p_values);
  loc uuid;
  day date;
begin
  w := app.finance_actor('finance.write');
  c := app.api_caller();
  perform app.finance_lock(w.tenant_id);
  if jsonb_typeof(kept -> 'location_id') is distinct from 'string' then
    raise exception 'a location is needed' using errcode = '22023', detail = 'location_id';
  end if;
  begin
    loc := (kept ->> 'location_id')::uuid;
  exception when invalid_text_representation then
    raise exception 'location_id is not an id' using errcode = '22023', detail = 'location_id';
  end;
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, loc);
  if jsonb_typeof(kept -> 'category_id') is distinct from 'string' then
    raise exception 'a category is needed' using errcode = '22023', detail = 'category_id';
  end if;
  if jsonb_typeof(kept -> 'amount') is distinct from 'number' then
    raise exception 'an amount is needed' using errcode = '22023', detail = 'amount';
  end if;
  if jsonb_typeof(kept -> 'payment_method') is distinct from 'string' then
    raise exception 'a payment method is needed' using errcode = '22023', detail = 'payment_method';
  end if;
  perform app.expense_check(w.tenant_id, kept, array(select jsonb_object_keys(kept)));
  day := coalesce((kept ->> 'business_date')::date, app.menu_business_day(w.tenant_id, loc));
  insert into public.expense (tenant_id, location_id, category_id, amount, business_date, payment_method, description,
                              supplier_id, receipt_file_id, created_by)
  values (w.tenant_id, loc, (kept ->> 'category_id')::uuid, (kept ->> 'amount')::bigint, day,
          (kept ->> 'payment_method')::app.payment_method, app.inv_text(kept, 'description', 500),
          (kept ->> 'supplier_id')::uuid, (kept ->> 'receipt_file_id')::uuid, c.user_id)
  returning expense.id into id;
  perform app.api_audit('expense.created', 'expense', id, null,
                        (select jsonb_build_object('location_id', x.location_id, 'category_id', x.category_id,
                                'amount', x.amount, 'business_date', x.business_date,
                                'payment_method', x.payment_method)
                         from public.expense x where x.id = create_expense.id), p_request_id);
end
$$;

create function app.update_expense(
  p_id uuid, p_changes jsonb, p_version int, p_request_id text default null,
  out outcome text, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  e public.expense;
  keys constant text[] := array['category_id', 'amount', 'business_date', 'payment_method', 'description', 'supplier_id',
                                'receipt_file_id'];
  key text;
  cur jsonb;
  nw jsonb;
  d record;
begin
  w := app.finance_actor('finance.write');
  if jsonb_typeof(p_changes) is distinct from 'object' then
    raise exception 'the changes are an object' using errcode = '22023';
  end if;
  for key in select jsonb_object_keys(p_changes) loop
    if not (key = any (keys)) then
      raise exception 'field % is not changed here', key using errcode = '22023', detail = key;
    end if;
  end loop;
  perform app.finance_lock(w.tenant_id);
  select * into e from public.expense x
  where x.tenant_id = w.tenant_id and x.id = p_id
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, x.location_id)
  for update;
  if not found then
    raise exception 'expense % not found', p_id using errcode = 'P0002';
  end if;
  version := e.version;
  if p_version is not null and p_version <> e.version then
    outcome := 'stale';
    return;
  end if;
  cur := jsonb_build_object('category_id', e.category_id, 'amount', e.amount, 'business_date', e.business_date,
                            'payment_method', e.payment_method, 'description', e.description,
                            'supplier_id', e.supplier_id, 'receipt_file_id', e.receipt_file_id);
  -- what came out of the drawer keeps its amount, day, method and supplier/receipt: the drawer says them
  if e.cash_movement_id is not null then
    for key in select k from jsonb_object_keys(p_changes) k where k not in ('category_id', 'description') loop
      if (p_changes -> key) is distinct from (cur -> key) then
        raise exception 'expense % came from a cash drawer: only its category and description change', p_id
          using errcode = '23001';
      end if;
    end loop;
  end if;
  perform app.expense_check(w.tenant_id, p_changes,
    array(select k from jsonb_object_keys(p_changes) k
          where not (k = 'category_id' and (p_changes -> k) is not distinct from (cur -> k))));
  nw := cur || p_changes;
  if p_changes ? 'description' then
    nw := nw || jsonb_build_object('description', to_jsonb(app.inv_text(p_changes, 'description', 500)));
  end if;
  d := app.floor_diff(cur, nw);
  if d.now_is = '{}' then
    outcome := 'same';
    return;
  end if;
  update public.expense x
  set category_id = (nw ->> 'category_id')::uuid, amount = (nw ->> 'amount')::bigint,
      business_date = (nw ->> 'business_date')::date, payment_method = (nw ->> 'payment_method')::app.payment_method,
      description = nw ->> 'description', supplier_id = (nw ->> 'supplier_id')::uuid,
      receipt_file_id = (nw ->> 'receipt_file_id')::uuid
  where x.tenant_id = w.tenant_id and x.id = p_id
  returning x.version into version;
  perform app.api_audit('expense.updated', 'expense', p_id, d.was, d.now_is, p_request_id);
  outcome := 'changed';
end
$$;

-- DELETE: the expense goes. One that came from the drawer is 23001 (409).
create function app.delete_expense(p_id uuid, p_request_id text default null, out changed boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  e public.expense;
begin
  w := app.finance_actor('finance.write');
  perform app.finance_lock(w.tenant_id);
  select * into e from public.expense x
  where x.tenant_id = w.tenant_id and x.id = p_id
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, x.location_id)
  for update;
  if not found then
    raise exception 'expense % not found', p_id using errcode = 'P0002';
  end if;
  if e.cash_movement_id is not null then
    raise exception 'expense % came from a cash drawer', p_id using errcode = '23001';
  end if;
  delete from public.expense x where x.tenant_id = w.tenant_id and x.id = p_id;
  changed := true;
  perform app.api_audit('expense.deleted', 'expense', p_id,
                        jsonb_build_object('location_id', e.location_id, 'category_id', e.category_id,
                                           'amount', e.amount, 'business_date', e.business_date,
                                           'payment_method', e.payment_method), null, p_request_id);
end
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- The drawer. The expense of a cash out is a function of the cash out and every correction in its chain.
create function app.sync_cash_out_expense(p_root public.pos_cash_movement) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  corrections bigint;
  deepest boolean;
  want bigint;
  cat uuid;
  e public.expense;
  exp_id uuid;
begin
  with recursive chain (id, amount, depth) as (
    select m.id, m.amount, 1 from public.pos_cash_movement m
    where m.tenant_id = p_root.tenant_id and m.kind = 'correction' and m.corrects_id = p_root.id
    union all
    select m.id, m.amount, c.depth + 1 from public.pos_cash_movement m
    join chain c on m.corrects_id = c.id
    where m.tenant_id = p_root.tenant_id and m.kind = 'correction' and c.depth < 50)
  select coalesce(sum(amount), 0), coalesce(bool_or(depth = 50), false) into corrections, deepest from chain;
  if deepest then
    raise warning 'cash movement %: a chain of corrections 50 deep or more; the rest is not counted', p_root.id;
  end if;
  want := p_root.amount - corrections;  -- a correction's sign is its effect on the drawer: up = less was spent
  select * into e from public.expense x where x.tenant_id = p_root.tenant_id and x.cash_movement_id = p_root.id for update;
  if want <= 0 then
    if found then
      delete from public.expense x where x.id = e.id;
      insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type, entity_id, before, after)
      values (p_root.tenant_id, 'system', 'pos', 'expense.deleted_by_correction', 'expense', e.id,
              jsonb_build_object('amount', e.amount), jsonb_build_object('cash_movement_id', p_root.id, 'corrections', corrections));
    end if;
  elsif found then
    if e.amount <> want then
      update public.expense x set amount = want where x.id = e.id;
      insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type, entity_id, before, after)
      values (p_root.tenant_id, 'system', 'pos', 'expense.corrected', 'expense', e.id,
              jsonb_build_object('amount', e.amount), jsonb_build_object('amount', want, 'corrections', corrections));
    end if;
  else
    cat := (select c.id from public.expense_category c
            where c.tenant_id = p_root.tenant_id and c.id = p_root.expense_category_id);
    cat := coalesce(cat, app.expense_fallback_category(p_root.tenant_id));
    insert into public.expense (tenant_id, location_id, category_id, amount, business_date, payment_method, description,
                                cash_movement_id, created_by)
    values (p_root.tenant_id, p_root.location_id, cat, want,
            app.menu_business_day(p_root.tenant_id, p_root.location_id, p_root.created_at_device), 'cash', p_root.note,
            p_root.id, p_root.created_by)
    returning id into exp_id;
    insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type, entity_id, after)
    values (p_root.tenant_id, 'system', 'pos', 'expense.from_cash_out', 'expense', exp_id,
            jsonb_build_object('cash_movement_id', p_root.id, 'category_id', cat, 'amount', want, 'corrections', corrections));
  end if;
end
$$;

-- AFTER INSERT on the movement; it never raises (a WARNING and the movement stays).
create function app.pos_cash_movement_to_expense() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  root public.pos_cash_movement;
  hops int := 0;
begin
  begin
    if new.kind = 'cash_out' then
      perform app.sync_cash_out_expense(new);
    elsif new.kind = 'correction' then
      -- up to the cash out it corrects, through corrections. No movement there yet (it can arrive later) is not an error:
      -- the cash out folds in the corrections already stored when it comes.
      select * into root from public.pos_cash_movement m where m.tenant_id = new.tenant_id and m.id = new.corrects_id;
      while found and root.kind = 'correction' and hops < 50 loop
        hops := hops + 1;
        select * into root from public.pos_cash_movement m where m.tenant_id = new.tenant_id and m.id = root.corrects_id;
      end loop;
      if found and root.kind = 'cash_out' then
        perform app.sync_cash_out_expense(root);
      elsif found and root.kind = 'correction' then
        raise warning 'cash movement %: a chain of corrections 50 deep or more', new.id;
      end if;
    end if;
  exception when others then
    raise warning 'cash movement % did not become an expense: % (%)', new.id, sqlerrm, sqlstate;
  end;
  return null;
end
$$;

create trigger cash_movement_to_expense after insert on public.pos_cash_movement
  for each row execute function app.pos_cash_movement_to_expense();

-- ---------------------------------------------------------------------------------------------------------------------------
revoke all on function
  app.finance_actor(text), app.finance_lock(uuid), app.seed_expense_categories(uuid), app.expense_fallback_category(uuid),
  app.expense_check(uuid, jsonb, text[]), app.sync_cash_out_expense(public.pos_cash_movement),
  app.pos_cash_movement_to_expense()
  from public, anon, authenticated, service_role;
revoke all on function
  app.read_expense_categories(uuid, uuid, boolean, int), app.read_expenses(uuid, uuid, int),
  app.create_expense_category(jsonb, text), app.update_expense_category(uuid, jsonb, int, text),
  app.delete_expense_category(uuid, text),
  app.create_expense(jsonb, text), app.update_expense(uuid, jsonb, int, text), app.delete_expense(uuid, text)
  from public, anon, service_role;
grant execute on function
  app.read_expense_categories(uuid, uuid, boolean, int), app.read_expenses(uuid, uuid, int),
  app.create_expense_category(jsonb, text), app.update_expense_category(uuid, jsonb, int, text),
  app.delete_expense_category(uuid, text),
  app.create_expense(jsonb, text), app.update_expense(uuid, jsonb, int, text), app.delete_expense(uuid, text)
  to authenticated;
