-- #462: the real API sets a menu item's price-check mark (`PATCH /v1/menu/items/{id}`, contract v0.17).
--
-- #310 (20261210200000_pos_price_changed_hold.sql) added the "open price" mark, but only the mock had
-- a route to set it. The real API's route is a back-office write on an account session: an owner,
-- admin or manager (`catalog.write`), never a PIN session and never the WhatsApp agent's tools (any
-- agent tool for it goes through `propose_change`). The API writes the audit row (`menu_item.marked`).
--
-- 1. app.set_menu_item_marks: the write, as the account (authenticated).

-- 1. The write -----------------------------------------------------------------------------------------
-- The account of the request's claims (app.api_caller), on an account session, with catalog.write both
-- in its claims and in its membership (as app.revoke_device): a refusal is 42501 (403). The item is a
-- menu item (not an imported modifier) of the tenant, at a location in the membership's scope or of
-- every location; anything else is P0002 (404, the tenancy rule). An item of every location changes
-- what every location's sales are checked against, so its mark needs a scope over every location of
-- the tenant (proposed by ERMO's agent): else 42501.
-- `p_version`, when given, must be the item's version: else nothing changes (`outcome` 'stale', the
-- API's 409 version_conflict). A null mark leaves it as it is. `outcome` 'same' when nothing changed
-- (no audit row), 'changed' otherwise; `version` is the item's version after the call.
create function app.set_menu_item_marks(
  p_item_id uuid, p_open_price boolean, p_version int,
  out outcome text, out was_open_price boolean, out open_price boolean, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  c record;
  member_role text;
  member_all boolean;
  member_locations uuid[];
  item public.menu_item;
begin
  c := app.api_caller();
  if (auth.jwt() ->> 'session') is distinct from 'account' or not app.has_permission('catalog.write') then
    raise exception 'catalog.write on an account session is needed to change a menu item' using errcode = '42501';
  end if;
  select m.role::text, m.all_locations, m.location_ids into member_role, member_all, member_locations
  from public.membership m where m.tenant_id = c.tenant_id and m.user_id = c.user_id;
  if not found or not 'catalog.write' = any (app.role_permissions(member_role)) then
    raise exception 'user % may not change the menu', c.user_id using errcode = '42501';
  end if;

  select * into item from public.menu_item i
  where i.tenant_id = c.tenant_id and i.id = p_item_id and i.kind <> 'modifier'
    and app.can_see_location(i.location_id)
    and (i.location_id is null or member_all or coalesce(i.location_id = any (member_locations), false))
  for no key update;
  if not found then
    raise exception 'menu item % not found', p_item_id using errcode = 'P0002';
  end if;
  if item.location_id is null and not member_all and exists (
       select 1 from public.location l
       where l.tenant_id = c.tenant_id and not coalesce(l.id = any (member_locations), false)) then
    raise exception 'menu item % is sold at locations outside the scope of user %', p_item_id, c.user_id
      using errcode = '42501';
  end if;

  was_open_price := item.open_price;
  open_price := item.open_price;
  version := item.version;
  if p_version is not null and p_version <> item.version then
    outcome := 'stale';
    return;
  end if;
  if p_open_price is null or p_open_price = item.open_price then
    outcome := 'same';
    return;
  end if;
  update public.menu_item i set open_price = p_open_price
  where i.tenant_id = c.tenant_id and i.id = p_item_id
  returning i.open_price, i.version into open_price, version;
  outcome := 'changed';
end
$$;
revoke all on function app.set_menu_item_marks(uuid, boolean, int) from public, anon, service_role;
grant execute on function app.set_menu_item_marks(uuid, boolean, int) to authenticated;
