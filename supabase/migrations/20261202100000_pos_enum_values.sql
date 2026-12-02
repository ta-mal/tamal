-- TM-121: new values for existing enums (docs/tamal/02-data-model.md section 3.1).
-- They live in their own migration because Postgres does not let a transaction use an enum value
-- it has just added; the POS tables that use them come in the next file.

-- People who use the POS with a PIN (tamal_contracts.permissions.Role).
alter type app.member_role add value 'cashier';
alter type app.member_role add value 'waiter';
alter type app.member_role add value 'kitchen';

-- A quick sale with no table (tamal_contracts.pos.OrderChannel).
alter type app.sale_channel add value 'counter';

-- Something sold that is neither a dish, a drink nor a combo (tamal_contracts.catalog.MenuItemKind).
alter type app.menu_item_kind add value 'other';
