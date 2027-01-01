-- TM-2223: what the supplier functions rest on (migrations/20261230160000_supplier_writes.sql): one name rule that is not
-- the table's, and the contract's delivery days. Everything is a tenant of this test's own; rolled back.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000002223'''
\set TB '''bbbbbbbb-0000-7000-8000-000000002223'''
insert into public.tenant (id, name) values (:TA, 'Taquería de los proveedores'), (:TB, 'Otra');

select lives_ok(format('insert into public.supplier (tenant_id, name, rfc, kind) values (%L, ''Carnes Pérez'', ''CPE150301AB1'', ''cfdi''), (%L, ''CARNES PEREZ'', ''OTR150301AB1'', ''cfdi'')', :TA, :TA),
                'an invoice can still bring a second company with the same name');
select throws_ok(format('select app.supplier_check_name(%L, null, ''carnes  perez'')', :TA), '23505', null, 'the back office cannot');
select lives_ok(format('select app.supplier_check_name(%L, null, ''carnes  perez'')', :TB), 'another restaurant can');
update public.supplier set is_active = false where tenant_id = :TA;
select lives_ok(format('select app.supplier_check_name(%L, null, ''carnes  perez'')', :TA), 'an archived one holds no name');

select lives_ok(format('update public.supplier set delivery_days = ''{1,2,3,4,5,6,7}'' where tenant_id = %L', :TA), 'one delivers every day');
select throws_ok(format('update public.supplier set delivery_days = ''{1,1}'' where tenant_id = %L', :TA), '23514', null, 'a day is said once');
select throws_ok(format('update public.supplier set delivery_days = ''{8}'' where tenant_id = %L', :TA), '23514', null, 'and is a day of the week');

select * from finish();
rollback;
