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
-- (mermia_api.pos.push_apply._why_not_stored, sales_reproject._FACT_ERRORS): class 23 (integrity),
-- class 22 (data) and our own 42501 refusals (constraint pos_document_refused) drop that document,
-- or those facts, alone and are answered back; any other error, a 42501 such as a grant lost in a
-- deploy included, is raised again and fails the call, so the push writes nothing. Time limits, a
-- lost connection and an un-paired device (P0002) are never caught here.
--
-- Each document and each order's facts arrive as their own JSON text and become jsonb inside their
-- own block: a document no jsonb can hold (a NUL character, 22P05), which the contract's models let
-- through, is refused alone, as when each document was its own parameter.
--
-- SECURITY INVOKER: it runs the definers the backend already runs, as the caller, with the
-- arguments the backend passed them before (p_tenant_id is the tenant app.pos_push_begin found for
-- the device, as push_apply passed it to app.pos_sales_refused, which refuses an order of another
-- tenant). It gives the backend no right it did not have: a grant revoked from one of them still
-- fails the push.
--
-- p_kinds[i] is 'order', 'shift', 'cash_movement' or 'pin_session'; p_docs[i] the document as JSON
-- text; p_facts[i] an order's sales facts (TicketFacts.as_json) as JSON text, or null to remove
-- them. Written in this order. One row per document, numbered from 1: what the database refused
-- of it (write_*), else for an order its facts' gap (facts_gap, as app.pos_project_order answers
-- it, or 'refused') and what refused them (facts_*).
create function app.pos_push_write_all(
  p_device_id uuid, p_tenant_id uuid, p_kinds text[], p_docs text[], p_facts text[]
)
returns table (doc_no int, write_state text, write_constraint text, write_message text,
               facts_gap text, facts_state text, facts_constraint text, facts_message text)
language plpgsql set search_path = ''
as $$
declare
  total constant int := coalesce(cardinality(p_kinds), 0);
  doc jsonb;
  st text;
  con text;
  msg text;
begin
  if coalesce(cardinality(p_docs), 0) <> total or coalesce(cardinality(p_facts), 0) <> total then
    raise exception 'pos push: % kinds, % documents and % facts', total, cardinality(p_docs),
      cardinality(p_facts) using errcode = '22023';
  end if;
  for i in 1 .. total loop
    doc_no := i;
    write_state := null; write_constraint := null; write_message := null;
    facts_gap := null; facts_state := null; facts_constraint := null; facts_message := null;
    begin
      doc := p_docs[i]::jsonb;
      case p_kinds[i]
        when 'order' then perform app.pos_push_write_order(p_device_id, doc);
        when 'shift' then perform app.pos_push_write_shift(p_device_id, doc);
        when 'cash_movement' then perform app.pos_push_write_cash_movement(p_device_id, doc);
        when 'pin_session' then perform app.pos_push_write_pin_session(p_device_id, doc);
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
    if p_kinds[i] = 'order' then
      begin
        facts_gap := app.pos_project_order(p_device_id, (doc ->> 'id')::uuid, p_facts[i]::jsonb);
      exception when integrity_constraint_violation or data_exception or insufficient_privilege then
        get stacked diagnostics st = returned_sqlstate, con = constraint_name, msg = message_text;
        if st = '42501' and con is distinct from 'pos_document_refused' then
          raise;
        end if;
        facts_state := st;
        facts_constraint := nullif(con, '');
        facts_message := msg;
        perform app.pos_sales_refused(p_tenant_id, (doc ->> 'id')::uuid,
                                      'sqlstate ' || st || coalesce(', constraint ' || nullif(con, ''), ''));
        facts_gap := 'refused';
      end;
    end if;
    return next;
  end loop;
end
$$;

revoke all on function app.pos_push_write_all(uuid, uuid, text[], text[], text[]) from public;
grant execute on function app.pos_push_write_all(uuid, uuid, text[], text[], text[]) to service_role;
