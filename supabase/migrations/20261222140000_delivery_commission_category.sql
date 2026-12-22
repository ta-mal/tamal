-- TM-1378: a ready category for the delivery apps' commissions (decision of 2026-12-22). The POS does not record which app an
-- order came from, so the commission cannot be calculated: it is captured as a variable expense.
--   - app.seed_expense_categories (a new restaurant's starter set) gets it; `create or replace` keeps its revoke;
--   - the restaurants that exist get this one category only: the rest of the set is not seeded again, or a default they
--     renamed or deleted would come back.
-- A restaurant with a category of that name, in any capitals and active or not, keeps its own.

create or replace function app.seed_expense_categories(p_tenant uuid) returns void
language sql security definer set search_path = ''
as $$
  insert into public.expense_category (tenant_id, name, kind)
  select p_tenant, d.name, d.kind::app.expense_kind
  from (values ('Renta', 'fixed'), ('Luz', 'fixed'), ('Agua', 'fixed'), ('Gas', 'fixed'),
               ('Mantenimiento', 'variable'), ('Insumos', 'variable'), ('Limpieza', 'variable'),
               ('Otros', 'variable'), ('Sin categoría', 'variable'), ('Comisiones de apps de entrega', 'variable')) d (name, kind)
  where not exists (select 1 from public.expense_category c
                    where c.tenant_id = p_tenant and lower(c.name) = lower(d.name))
  on conflict (tenant_id, name) do nothing
$$;

insert into public.expense_category (tenant_id, name, kind)
select t.id, 'Comisiones de apps de entrega', 'variable'
from public.tenant t
where not exists (select 1 from public.expense_category c
                  where c.tenant_id = t.id and lower(c.name) = lower('Comisiones de apps de entrega'))
on conflict (tenant_id, name) do nothing;
