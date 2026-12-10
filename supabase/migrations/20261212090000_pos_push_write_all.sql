-- TM-523: a push writes its documents, and projects its orders' sales facts, in one call.
--
-- On staging every statement of a push is a network round trip to the database. A push wrote each
-- document in a savepoint of its own and then each order's facts in another: six round trips an
-- order, about 1,220 for 200 orders, past the push's 8 s cap (#452, #523). This function runs the
-- same steps, in the same order, inside the database: for each document, its write function in a
-- block of its own (a subtransaction, as the savepoint was), then for an order its facts
-- (app.pos_project_order) in another; a refusal of the facts leaves the durable gap
-- (app.pos_sales_refused), as the push did. The push now waits on the database a fixed number of
-- times, whatever its size.
--
-- What is one document's error and what fails the whole push is unchanged
-- (mermia_api.pos.push_apply._DOCUMENT_ERRORS, sales_reproject._FACT_ERRORS): class 23
-- (integrity), class 22 (data) and our own 42501 refusals (constraint pos_document_refused) drop
-- that document, or those facts, alone and are answered back; any other error, a 42501 such as a
-- grant lost in a deploy included, is raised again and fails the call, so the push writes nothing.
-- Time limits, a lost connection and an un-paired device (P0002) are never caught here.
--
-- SECURITY INVOKER: it runs the definers the backend already runs, as the caller, with the
-- arguments the backend passed them before (p_tenant_id is the tenant app.pos_push_begin found for
-- the device, as push_apply passed it to app.pos_sales_refused). It gives the backend no right it
-- did not have: a grant revoked from one of them still fails the push.
--
-- p_docs: [{"kind": "order" | "shift" | "cash_movement" | "pin_session", "doc": <document>,
--           "facts": <TicketFacts.as_json> | null}], in the order to write them. One row per
-- document, numbered from 1: what the database refused of it (write_*), else for an order its
-- facts' gap (facts_gap, as app.pos_project_order answers it, or 'refused') and what refused them
-- (facts_*).
create function app.pos_push_write_all(p_device_id uuid, p_tenant_id uuid, p_docs jsonb)
returns table (doc_no int, write_state text, write_constraint text, write_message text,
               facts_gap text, facts_state text, facts_constraint text, facts_message text)
language plpgsql set search_path = ''
as $$
declare
  w record;
  st text;
  con text;
  msg text;
begin
  for w in select x.value as item, x.ordinality::int as i
           from jsonb_array_elements(p_docs) with ordinality as x
           order by x.ordinality
  loop
    doc_no := w.i;
    write_state := null; write_constraint := null; write_message := null;
    facts_gap := null; facts_state := null; facts_constraint := null; facts_message := null;
    begin
      case w.item ->> 'kind'
        when 'order' then perform app.pos_push_write_order(p_device_id, w.item -> 'doc');
        when 'shift' then perform app.pos_push_write_shift(p_device_id, w.item -> 'doc');
        when 'cash_movement' then perform app.pos_push_write_cash_movement(p_device_id, w.item -> 'doc');
        when 'pin_session' then perform app.pos_push_write_pin_session(p_device_id, w.item -> 'doc');
      end case;  -- another kind raises case_not_found, which fails the call
    exception when integrity_constraint_violation or data_exception or insufficient_privilege then
      get stacked diagnostics st = returned_sqlstate, con = constraint_name, msg = message_text;
      if st = '42501' and con is distinct from 'pos_document_refused' then
        raise;  -- not the document's: the whole push fails
      end if;
      write_state := st;
      write_constraint := nullif(con, '');
      write_message := msg;
      return next;
      continue;
    end;
    if w.item ->> 'kind' = 'order' then
      begin
        facts_gap := app.pos_project_order(p_device_id, (w.item -> 'doc' ->> 'id')::uuid,
                                           nullif(w.item -> 'facts', 'null'::jsonb));
      exception when integrity_constraint_violation or data_exception or insufficient_privilege then
        get stacked diagnostics st = returned_sqlstate, con = constraint_name, msg = message_text;
        if st = '42501' and con is distinct from 'pos_document_refused' then
          raise;
        end if;
        facts_state := st;
        facts_constraint := nullif(con, '');
        facts_message := msg;
        perform app.pos_sales_refused(p_tenant_id, (w.item -> 'doc' ->> 'id')::uuid,
                                      'sqlstate ' || st || coalesce(', constraint ' || nullif(con, ''), ''));
        facts_gap := 'refused';
      end;
    end if;
    return next;
  end loop;
end
$$;

revoke all on function app.pos_push_write_all(uuid, uuid, jsonb) from public;
grant execute on function app.pos_push_write_all(uuid, uuid, jsonb) to service_role;
