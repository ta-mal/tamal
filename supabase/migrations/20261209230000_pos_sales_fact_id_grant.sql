-- #348: the held-sales list (mermia_api.v1.sales_review_data, as service_role) finds each row's
-- POS ticket by its key, app.pos_sales_fact_id(tenant, 'order', order id), as app.pos_sales_gaps
-- does, instead of matching sale_ticket.external_id (no index: the list read every ticket of the
-- tenant, or of the location once per row).
--
-- The function is a pure md5 of its arguments (immutable, no table read), so the grant gives the
-- backend nothing it could not compute itself. It stays closed to everyone else.
revoke all on function app.pos_sales_fact_id(uuid, text, uuid) from public, anon, authenticated;
grant execute on function app.pos_sales_fact_id(uuid, text, uuid) to service_role;
