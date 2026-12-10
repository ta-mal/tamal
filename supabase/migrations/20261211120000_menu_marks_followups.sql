-- #470: review leftovers of the price-hold follow-ups (#464, 20261210235900_menu_item_marks.sql).
--
-- 1. A tenant's `default_tax_rate` setting is a valid rate or absent (#470 item 6). The push
--    (app.pos_push_menu_prices), the snapshot (mermia_api.pos.documents) and the trigger
--    app.sync_tax_default_changed all cast it to numeric, so a malformed value made every push of the
--    tenant fail, and the trigger's WHEN clause made the row impossible to update, the repair included.
--    The check mirrors the contract's `Rate` (tamal_contracts.common), which the snapshot parses the
--    settings with: a JSON string (a number is refused, "send decimals as strings"), one digit before
--    the point and up to 4 after ("0.16", "0.08"). Nothing writes settings outside
--    service-role SQL today; onboarding will (#305). Adding it fails loudly if any tenant already has a
--    malformed rate: none is known to.
-- 2. app.set_menu_item_marks writes its own audit row (`menu_item.marked`, both marks before and after)
--    when it changes an item (#470 item 5), as the confirmation-service functions do, so a future
--    caller (another route on an account session) cannot skip it. The row is the account's
--    (`actor_kind` 'user', channel 'web', from app.api_audit): the function still needs an account
--    session, so a job cannot call it. `p_request_id` is the API request's id for the row (null for a
--    caller with none). The body is 20261210235900_menu_item_marks.sql part 3's otherwise.
--    Deploy note: the API and this migration go out together; an old API's 4-argument call would run
--    this function and then write a second audit row from the route.

-- 1. The rate -------------------------------------------------------------------------------------------
-- No cast in the check, so evaluating it can never fail on the value it checks. `settings` itself is a
-- JSON object (every reader merges it into the defaults as one), else `?` would look in an array.
-- TODO: #473 a dated history of the default rate, so an order is checked against its own day's rate.
alter table public.tenant add constraint tenant_default_tax_rate_valid check (
  case when jsonb_typeof(settings) <> 'object' then false
       when settings ? 'default_tax_rate'
    then jsonb_typeof(settings -> 'default_tax_rate') = 'string'
         and (settings ->> 'default_tax_rate') ~ '^[0-9](\.[0-9]{1,4})?$'
    else true
  end
);

-- 2. The audit row ------------------------------------------------------------------------------------
drop function app.set_menu_item_marks(uuid, boolean, boolean, int);
create function app.set_menu_item_marks(
  p_item_id uuid, p_open_price boolean, p_sold_by_weight boolean, p_version int,
  p_request_id text default null,
  out outcome text, out was_open_price boolean, out was_sold_by_weight boolean,
  out open_price boolean, out sold_by_weight boolean, out version int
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
  was_sold_by_weight := item.sold_by_weight;
  open_price := item.open_price;
  sold_by_weight := item.sold_by_weight;
  version := item.version;
  if p_version is not null and p_version <> item.version then
    outcome := 'stale';
    return;
  end if;
  if coalesce(p_open_price, item.open_price) = item.open_price
     and coalesce(p_sold_by_weight, item.sold_by_weight) = item.sold_by_weight then
    outcome := 'same';
    return;
  end if;
  update public.menu_item i
  set open_price = coalesce(p_open_price, i.open_price),
      sold_by_weight = coalesce(p_sold_by_weight, i.sold_by_weight)
  where i.tenant_id = c.tenant_id and i.id = p_item_id
  returning i.open_price, i.sold_by_weight, i.version into open_price, sold_by_weight, version;
  perform app.api_audit(
    'menu_item.marked', 'menu_item', p_item_id,
    jsonb_build_object('open_price', was_open_price, 'sold_by_weight', was_sold_by_weight),
    jsonb_build_object('open_price', open_price, 'sold_by_weight', sold_by_weight),
    p_request_id);
  outcome := 'changed';
end
$$;
revoke all on function app.set_menu_item_marks(uuid, boolean, boolean, int, text) from public, anon, service_role;
grant execute on function app.set_menu_item_marks(uuid, boolean, boolean, int, text) to authenticated;
