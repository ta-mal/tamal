-- TM-648 (#648, proposed): a PIN session never reads purchase prices either (contract v0.31).
--
-- Purchase lines carry what each ingredient was bought for and its price change in percent. A
-- PIN session's token lasts 10 minutes on a shared tablet, as with dish costs (#643), so
-- `purchasing.read` joins the permissions a PIN never opens
-- (tamal_contracts.permissions.PIN_SESSION_EXCLUDED_PERMISSIONS; a pytest compares the two,
-- packages/contracts/tests/test_role_permissions_db.py). `app.has_permission` then withholds it
-- from a token whose `session` claim is not 'account': the purchasing tables' row-level security
-- (`supplier`, `ingredient_alias`, `purchase_doc`, `purchase_line`) reads nothing for it. A
-- person's own account keeps it.
--
-- And `app.read_forbidden` names the session, not the role, when the role holds every permission
-- it lacks: an owner by PIN heard "role owner may not read this", which an owner may.

create or replace function app.pin_session_excluded_permissions() returns text[]
language sql immutable set search_path = ''
as $$
  select array['staff.manage', 'devices.manage', 'settings.manage', 'finance.read', 'finance.write',
               'sales.review', 'costing.read', 'purchasing.read']
$$;

-- The body of 20261203200000_read_rpcs_require_role.sql, with the session's own message.
create or replace function app.read_forbidden(perms text[]) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  role_name constant text := nullif(btrim(auth.jwt() ->> 'app_role'), '');
  missing text[];
begin
  if (select r.rolsuper or r.rolbypassrls from pg_catalog.pg_roles r where r.rolname = current_user) then
    return null;
  end if;
  if role_name is null then
    return app.rpc_error('forbidden', 'the token carries no app_role');
  end if;
  missing := array(select p from unnest(perms) with ordinality u(p, o) where not app.has_permission(p) order by o);
  if cardinality(missing) = 0 then
    return null;
  end if;
  -- the role holds each of them: what is missing is an account (has_permission's session rule)
  if missing <@ app.role_permissions(role_name) then
    return app.rpc_error('forbidden', format('%s may not read this (needs %s, which takes an account)',
      case when auth.jwt() ->> 'session' = 'pin' then 'a PIN session' else 'a session without an account' end,
      array_to_string(missing, ', ')));
  end if;
  return app.rpc_error('forbidden', format('role %s may not read this (needs %s)', role_name, array_to_string(missing, ', ')));
end
$$;
