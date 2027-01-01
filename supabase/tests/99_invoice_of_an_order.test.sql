-- TM-2232 (migrations/20261230190000_invoice_of_an_order.sql): who may call the two new functions, how the four that changed run, and
-- that a purchase is the rest of one of its own restaurant. What they do to stock, prices and orders, and in parallel, is in
-- apps/api/tests/pos/test_purchase_orders_route_db.py. Everything is a tenant of this test's own; rolled back.
begin;
select * from no_plan();

select ok(has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute')
          and not has_function_privilege('service_role', f, 'execute'), f || ': a session only')
from unnest(array['app.link_invoice_order(uuid, jsonb, text)', 'app.split_delivery(uuid, uuid, text)']) f;
select ok(p.prosecdef = (p.proname <> 'purchase_cancel_preview') and p.proconfig @> array['search_path=""'],
          p.proname || ' runs as before: its owner''s rights (the preview, the caller''s) and no search_path')
from pg_proc p
where p.pronamespace = 'app'::regnamespace
  and p.proname in ('link_invoice_order', 'split_delivery', 'reverse_purchase', 'purchase_cancel_preview');

\set TA '''aaaaaaaa-0000-7000-8000-000000002232'''
\set TB '''bbbbbbbb-0000-7000-8000-000000002232'''
\set DOC '''dddddddd-0000-7000-8000-000000002232'''
insert into public.tenant (id, name) values (:TA, 'Taquería de la entrega'), (:TB, 'Otra');
insert into public.purchase_doc (id, tenant_id, kind, status, document_date) values (:DOC, :TA, 'manual', 'confirmed', '2026-12-30');
select lives_ok(format('insert into public.purchase_doc (tenant_id, kind, status, document_date, rest_of_purchase_id) values (%L, ''manual'', ''confirmed'', ''2026-12-30'', %L)', :TA, :DOC),
                'the rest of a delivery is a purchase');
select throws_ok(format('insert into public.purchase_doc (tenant_id, kind, status, document_date, rest_of_purchase_id) values (%L, ''manual'', ''confirmed'', ''2026-12-30'', %L)', :TB, :DOC),
                 '23503', null, 'never of another restaurant''s');

select * from finish();
rollback;
