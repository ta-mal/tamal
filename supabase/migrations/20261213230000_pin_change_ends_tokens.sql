-- #593: setting a person's PIN again, or clearing it, ends the back-office tokens their PIN
-- sessions got (`public.pos_session_token`, #590). A PIN is set again when it may have been seen;
-- until now those tokens kept reading until they ran out (up to 10 minutes). Their rows are
-- deleted in the same transaction as the change, so the next call with one is `401
-- unauthenticated` (contract section 5.7).
--
-- A trigger, not a line in each writer: `app.set_staff_pin` (always a new salt), `app.update_staff`
-- (a PIN cleared when a location is added), and any later path that changes the PIN columns are
-- all covered. A new name, role, place or `is_active` keeps the tokens: the token check reads
-- those again on every call (`mermia_api.v1.pin_tokens`).
--
-- A definer: the writer of `staff` may be a role that cannot delete from the backend's token
-- table. It deletes only that person's rows in that tenant. `POST /v1/pos/sessions` holds the
-- person's row `for share` while it gives a token, so a token given during the change waits for
-- it (and then finds the new PIN) or is written before it (and then deleted here).
create function app.pin_change_ends_tokens() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.pos_session_token t where t.tenant_id = new.tenant_id and t.staff_id = new.id;
  return null;
end
$$;

revoke all on function app.pin_change_ends_tokens() from public, anon, authenticated, service_role;

create trigger pin_change_ends_tokens after update of pin_salt, pin_key_sealed on public.staff
  for each row when (old.pin_salt is distinct from new.pin_salt
                     or old.pin_key_sealed is distinct from new.pin_key_sealed)
  execute function app.pin_change_ends_tokens();
