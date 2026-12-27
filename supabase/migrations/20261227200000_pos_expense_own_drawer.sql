-- #1760 (proposed, recommended default "corrige-su-cajon", skeptic review round 1): a cash out's
-- expense follows the drawer. A correction counts in a drawer's expected cash only when its chain
-- of corrections reaches a movement of that drawer (money rule 14, `correction_chain`), so only the
-- corrections in the cash out's own shift, through corrections of that shift, change its expense.
-- Before, a correction filed in another drawer (no tablet writes one) lowered or deleted the
-- expense while it counted in no drawer. Same function as `20261214150000_expenses_api.sql` but
-- the `shift_id` and `location_id` tests in both arms of the chain (a shift is one location's; one
-- of another location naming it is not its drawer's, security review round 2). Then the expenses
-- a correction changed are synced again, so they come back to what their own drawer says: a cash
-- out that has a correction and an expense, or whose expense a correction deleted (its audit row).
-- A cash out that never had an expense (stored before expenses existed) still gets none, and a
-- row that fails is left as it was with a warning, as the trigger does (skeptic review round 2).
-- DB test `apps/api/tests/pos/test_expense_own_drawer_db_1760.py`.
create or replace function app.sync_cash_out_expense(p_root public.pos_cash_movement) returns void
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
      and m.shift_id = p_root.shift_id and m.location_id = p_root.location_id
    union all
    select m.id, m.amount, c.depth + 1 from public.pos_cash_movement m
    join chain c on m.corrects_id = c.id
    where m.tenant_id = p_root.tenant_id and m.kind = 'correction' and m.shift_id = p_root.shift_id
      and m.location_id = p_root.location_id and c.depth < 50)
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

-- The expenses a correction changed, synced again under the rule above (a chain always starts
-- with a correction of the cash out itself).
do $$
declare
  r public.pos_cash_movement;
begin
  for r in
    select m.* from public.pos_cash_movement m
    where m.kind = 'cash_out'
      and exists (select 1 from public.pos_cash_movement c
                  where c.tenant_id = m.tenant_id and c.kind = 'correction' and c.corrects_id = m.id)
      and (exists (select 1 from public.expense x
                   where x.tenant_id = m.tenant_id and x.cash_movement_id = m.id)
           or exists (select 1 from public.audit_log a
                      where a.tenant_id = m.tenant_id and a.action = 'expense.deleted_by_correction'
                        and a.after ->> 'cash_movement_id' = m.id::text))
  loop
    begin
      perform app.sync_cash_out_expense(r);
    exception when others then
      raise warning 'cash movement %: its expense was not synced again: %', r.id, sqlerrm;
    end;
  end loop;
end
$$;
