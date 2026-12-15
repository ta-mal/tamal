-- #912 (database part; the server and the tablet mask these texts since PR #937): no card number
-- or CLABE stays in the places #937 started to mask for new data.
--
-- What was stored before is masked here, with the rules of 20261217110000_card_numbers_masked.sql
-- (app.redact_card_text 'note', the same as tamal_pos_core.references.redact_note):
--   - pos_order.table_label, pos_check.label, the `name` of each option in pos_order_line.modifiers;
--   - the strings, keys and numbers of pos_order_event.data (the rule of `_json_texts`: a canonical
--     id and an ISO moment that is a real date are kept; a number is text to whoever typed it, and
--     one above 2^53 is masked by its length);
--   - the texts of a shift: close_note, close_recount_reason, resolved_reason and the same texts in
--     `received` and `recount`;
--   - sale_ticket.table_label and payment.provider_ref (the sales copies);
--   - the audit_log copies of an order or a shift (`before` and `after`).
-- NOT touched, on purpose: the note of a discount. A manager's PIN proof signs the words they saw
-- (`pin.discount_authorization_message`: reason and note), so a masked note no longer matches its
-- proof. The stored proof and the stored note therefore stay as this migration finds them (every
-- `discount` object, in a row or in an audit copy, is skipped; 20261217110000 had already masked
-- some discount notes in rows); the push masks a discount note when it arrives, after the proof
-- was checked on the raw words, and again when it merges a stored one (merge.py), and #931
-- settles what a re-push of such an order does.
--
-- Like 20261217110000: app.mask_stored_card_texts() is owner-only; audit_log, pos_order_event and
-- the guarded columns are changed only by the one statement at the end, which lifts their triggers
-- and puts them back (no function may do it, 50_exposure). It changes nothing but digits into `*`
-- (and, in event data, a number that is a card into text) and flags what it touched
-- `reference_redacted`; every order it touched also gets a new change_seq, so tablets pull the
-- masked copy. It writes one audit_log row per tenant, `pos.card_texts_masked`, with row counts
-- only, and is safe to run twice (the second run finds nothing and writes nothing).

-- Whether `p_text` is an ISO moment whose date and clock exist: as `_real_moment` in references.py
-- and `realMoment` in apps/app/src/local/redactText.ts (month 1-12, a day of the month, hour 0-23,
-- minute and second 0-59, an offset of at most 23:59).
create function app.is_real_moment(p_text text) returns boolean
language plpgsql immutable set search_path = ''
as $$
declare
  y int;
  mo int;
  d int;
  zone text;
  leap boolean;
  days constant int[] := array[31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
begin
  if p_text is null or p_text !~* '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,9})?)?(Z|[+-][0-9]{2}:[0-9]{2})?$' then
    return false;
  end if;
  y := substr(p_text, 1, 4)::int;
  mo := substr(p_text, 6, 2)::int;
  d := substr(p_text, 9, 2)::int;
  leap := y % 4 = 0 and (y % 100 <> 0 or y % 400 = 0);
  if mo < 1 or mo > 12 or d < 1 or d > days[mo] + (case when mo = 2 and leap then 1 else 0 end) then
    return false;
  end if;
  if substr(p_text, 12, 2)::int > 23 or substr(p_text, 15, 2)::int > 59 then
    return false;
  end if;
  if substr(p_text, 17, 1) = ':' and substr(p_text, 18, 2)::int > 59 then
    return false;
  end if;
  zone := substring(p_text from '([+-][0-9]{2}:[0-9]{2})$');
  return zone is null or (substr(zone, 2, 2)::int <= 23 and substr(zone, 5, 2)::int <= 59);
end
$$;

-- A number's text masked by its length: all digits but the last four, once it has more than 12
-- significant ones (leading zeros not counted); nothing changes otherwise.
create function app.redact_card_long(p_text text) returns text
language plpgsql immutable set search_path = ''
as $$
declare
  all_digits constant text := regexp_replace(p_text, '[^0-9]', '', 'g');
  significant constant int := char_length(ltrim(all_digits, '0'));
  seen int := 0;
  result text := '';
begin
  if significant <= 12 then
    return p_text;
  end if;
  for i in 1 .. char_length(p_text) loop
    if substr(p_text, i, 1) ~ '^[0-9]$' then
      seen := seen + 1;
      result := result || case when seen <= char_length(all_digits) - 4 then '*' else substr(p_text, i, 1) end;
    else
      result := result || substr(p_text, i, 1);
    end if;
  end loop;
  return result;
end
$$;

-- An order event's `data`: `_json_texts` of references.py. Every string, key and number is masked as
-- a note; kept as they are: a canonical id and an ISO moment that is a real date. A masked number
-- becomes a string; a number above 2^53 or below 0.01 (which code and tablet write with an
-- exponent, or with leading zeros, or round) and a fraction of 13 or more significant digits are
-- masked by their length (app.redact_card_long); the digits kept are the number's own, not the
-- rounded ones a tablet writes. (Postgres keeps a number as digits, so it cannot tell 1e21 from
-- 1000000000000000000000: it masks it, where the code keeps `1e+21`. That only masks more.)
create function app.redact_card_data(p_data jsonb) returns jsonb
language plpgsql immutable set search_path = ''
as $$
declare
  result jsonb;
  k text;
  v jsonb;
  txt text;
  clean text;
  num numeric;
begin
  case jsonb_typeof(p_data)
    when 'string' then
      txt := p_data #>> '{}';
      if app.is_real_moment(txt)
         or txt ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        return p_data;
      end if;
      clean := app.redact_card_text('note', txt);
      return case when clean = txt then p_data else to_jsonb(clean) end;
    when 'number' then
      txt := p_data #>> '{}';
      if txt ~ '^-?[0-9]+\.0+$' then
        txt := regexp_replace(txt, '\.0+$', '');  -- a whole number is written without ".0"
      end if;
      num := (p_data #>> '{}')::numeric;
      if (num <> 0 and abs(num) < 0.01) or abs(num) > 9007199254740992 then
        -- code and tablet mask a number below 0.01 by its length: with an exponent (4.2424e-7)
        -- it is one word with an `e`, in fixed form (0.0000424...) its leading zeros push its
        -- digits past a word of 19, and no rule of a note sees either; here it is the digits
        -- stored, leading zeros not counted
        clean := app.redact_card_long(txt);
      else
        clean := app.redact_card_text('note', txt);
        if txt ~ '\.' then
          -- a fraction of 13 or more significant digits too: a double drops a trailing zero and
          -- rounds the rest, so the stored digits (plus a guess) could give a card back whole
          clean := app.redact_card_long(clean);
        end if;
      end if;
      return case when clean = txt then p_data else to_jsonb(clean) end;
    when 'array' then
      select coalesce(jsonb_agg(app.redact_card_data(x) order by n), '[]') into result
      from jsonb_array_elements(p_data) with ordinality as t (x, n);
      return result;
    when 'object' then
      result := '{}';
      for k, v in select key, value from jsonb_each(p_data) loop
        result := result || jsonb_build_object(app.redact_card_text('note', k), app.redact_card_data(v));
      end loop;
      return result;
    else
      return p_data;
  end case;
end
$$;

-- A list of options (`pos_order_line.modifiers`): each `name` masked as a note.
create function app.redact_card_names(p_list jsonb) returns jsonb
language sql immutable set search_path = ''
as $$
  select case when jsonb_typeof(p_list) = 'array' then
    (select coalesce(jsonb_agg(case when jsonb_typeof(m -> 'name') = 'string'
                                    then jsonb_set(m, '{name}', to_jsonb(app.redact_card_text('note', m ->> 'name')))
                                    else m end order by n), '[]')
     from jsonb_array_elements(p_list) with ordinality as t (m, n))
    else p_list end
$$;

-- The document of an order, or the part of one an audit row keeps: the table label, each check's
-- label, each option's name, each event's `data`. A line's own name, notes and discounts are not
-- touched here (a discount note is signed by a PIN proof).
create function app.redact_card_order_doc(p_doc jsonb) returns jsonb
language plpgsql immutable set search_path = ''
as $$
declare
  r jsonb := p_doc;
begin
  if jsonb_typeof(p_doc) <> 'object' then
    return p_doc;
  end if;
  if jsonb_typeof(r -> 'table_label') = 'string' then
    r := jsonb_set(r, '{table_label}', to_jsonb(app.redact_card_text('note', r ->> 'table_label')));
  end if;
  if jsonb_typeof(r -> 'checks') = 'array' then
    r := jsonb_set(r, '{checks}', (
      select coalesce(jsonb_agg(case when jsonb_typeof(c -> 'label') = 'string'
                                     then jsonb_set(c, '{label}', to_jsonb(app.redact_card_text('note', c ->> 'label')))
                                     else c end order by n), '[]')
      from jsonb_array_elements(r -> 'checks') with ordinality as t (c, n)));
  end if;
  if jsonb_typeof(r -> 'lines') = 'array' then
    r := jsonb_set(r, '{lines}', (
      select coalesce(jsonb_agg(case when jsonb_typeof(l -> 'modifiers') = 'array'
                                     then jsonb_set(l, '{modifiers}', app.redact_card_names(l -> 'modifiers'))
                                     else l end order by n), '[]')
      from jsonb_array_elements(r -> 'lines') with ordinality as t (l, n)));
  end if;
  if jsonb_typeof(r -> 'events') = 'array' then
    r := jsonb_set(r, '{events}', (
      select coalesce(jsonb_agg(case when jsonb_typeof(e -> 'data') = 'object'
                                     then jsonb_set(e, '{data}', app.redact_card_data(e -> 'data'))
                                     else e end order by n), '[]')
      from jsonb_array_elements(r -> 'events') with ordinality as t (e, n)));
  end if;
  return r;
end
$$;

-- A document in which every string under one of `p_keys`, at any depth, is a note to mask (the
-- texts of a shift: its close, `received`, `recount`, resolution and what an audit row keeps).
create function app.redact_card_keys(p_doc jsonb, p_keys text[]) returns jsonb
language plpgsql immutable set search_path = ''
as $$
declare
  result jsonb;
  k text;
  v jsonb;
begin
  case jsonb_typeof(p_doc)
    when 'object' then
      result := '{}';
      for k, v in select key, value from jsonb_each(p_doc) loop
        if jsonb_typeof(v) = 'string' and k = any (p_keys) then
          result := result || jsonb_build_object(k, app.redact_card_text('note', v #>> '{}'));
        else
          result := result || jsonb_build_object(k, app.redact_card_keys(v, p_keys));
        end if;
      end loop;
      return result;
    when 'array' then
      select coalesce(jsonb_agg(app.redact_card_keys(x, p_keys) order by n), '[]') into result
      from jsonb_array_elements(p_doc) with ordinality as t (x, n);
      return result;
    else
      return p_doc;
  end case;
end
$$;

-- What was stored before. Returns the number of rows masked per table.
create function app.mask_stored_card_texts() returns jsonb
language plpgsql set search_path = ''
as $$
declare
  counts jsonb := '{}';
  touched_orders uuid[] := '{}';
  ids uuid[];
  shift_keys constant text[] := array['note', 'recount_reason', 'reason', 'resolved_reason',
                                      'close_note', 'close_recount_reason'];
begin
  create temporary table if not exists tm_card_texts_masked (tenant_id uuid, tbl text) on commit drop;
  delete from pg_temp.tm_card_texts_masked;

  with u as (
    update public.pos_order o
    set table_label = app.redact_card_text('note', o.table_label)
    where app.redact_card_text('note', o.table_label) is distinct from o.table_label
    returning o.tenant_id, o.id
  ), t as (insert into pg_temp.tm_card_texts_masked select tenant_id, 'pos_order' from u)
  select coalesce(array_agg(id), '{}') into ids from u;
  touched_orders := touched_orders || ids;

  with u as (
    update public.pos_check c
    set label = app.redact_card_text('note', c.label)
    where app.redact_card_text('note', c.label) is distinct from c.label
    returning c.tenant_id, c.order_id
  ), t as (insert into pg_temp.tm_card_texts_masked select tenant_id, 'pos_check' from u)
  select coalesce(array_agg(distinct order_id), '{}') into ids from u;
  touched_orders := touched_orders || ids;

  with r as (
    select l.id, app.redact_card_names(l.modifiers) as m from public.pos_order_line l
  ), u as (
    update public.pos_order_line l
    set modifiers = r.m
    from r
    where r.id = l.id and r.m is distinct from l.modifiers
    returning l.tenant_id, l.order_id
  ), t as (insert into pg_temp.tm_card_texts_masked select tenant_id, 'pos_order_line' from u)
  select coalesce(array_agg(distinct order_id), '{}') into ids from u;
  touched_orders := touched_orders || ids;

  with r as (
    select e.id, app.redact_card_data(e.data) as d from public.pos_order_event e
  ), u as (
    update public.pos_order_event e
    set data = r.d
    from r
    where r.id = e.id and r.d is distinct from e.data
    returning e.tenant_id, e.order_id
  ), t as (insert into pg_temp.tm_card_texts_masked select tenant_id, 'pos_order_event' from u)
  select coalesce(array_agg(distinct order_id), '{}') into ids from u;
  touched_orders := touched_orders || ids;

  -- an order whose text was masked (here or in a child row) says so and gets a new number, so a
  -- tablet pulls it (an event or a label does not move the order's number by itself)
  update public.pos_order o
  set flags = app.in_flag_order(o.flags || array['reference_redacted']), change_seq = o.change_seq
  where o.id = any (touched_orders);

  with r as (
    select s.id, app.redact_card_text('note', s.close_note) as note,
           app.redact_card_text('note', s.close_recount_reason) as recount_reason,
           app.redact_card_text('note', s.resolved_reason) as resolved_reason,
           app.redact_card_keys(s.received, array['note', 'recount_reason']) as received,
           app.redact_card_keys(s.recount, array['note', 'recount_reason']) as recount
    from public.pos_shift s
  ), u as (
    update public.pos_shift s
    set close_note = r.note, close_recount_reason = r.recount_reason, resolved_reason = r.resolved_reason,
        received = r.received, recount = r.recount,
        flags = app.in_flag_order(s.flags || array['reference_redacted'])
    from r
    where r.id = s.id
      and (r.note is distinct from s.close_note or r.recount_reason is distinct from s.close_recount_reason
           or r.resolved_reason is distinct from s.resolved_reason or r.received is distinct from s.received
           or r.recount is distinct from s.recount)
    returning s.tenant_id
  )
  insert into pg_temp.tm_card_texts_masked select tenant_id, 'pos_shift' from u;

  -- the sales copies: the ticket's table label and a payment's reference
  with u as (
    update public.sale_ticket x
    set table_label = app.redact_card_text('note', x.table_label)
    where app.redact_card_text('note', x.table_label) is distinct from x.table_label
    returning x.tenant_id
  )
  insert into pg_temp.tm_card_texts_masked select tenant_id, 'sale_ticket' from u;

  with u as (
    update public.payment y
    set provider_ref = app.redact_card_text(y.method::text, y.provider_ref)
    where app.redact_card_text(y.method::text, y.provider_ref) is distinct from y.provider_ref
    returning y.tenant_id
  )
  insert into pg_temp.tm_card_texts_masked select tenant_id, 'payment' from u;

  -- the audit copies of an order or a shift as it was written or changed (each worked out once)
  with u as (
    update public.audit_log a
    set before = r.b, after = r.a
    from (select l.id, app.redact_card_order_doc(l.before) as b, app.redact_card_order_doc(l.after) as a
          from public.audit_log l where l.entity_type = 'pos_order') r
    where a.id = r.id and (r.b is distinct from a.before or r.a is distinct from a.after)
    returning a.tenant_id
  )
  insert into pg_temp.tm_card_texts_masked select tenant_id, 'audit_log' from u;

  with u as (
    update public.audit_log a
    set before = r.b, after = r.a
    from (select l.id, app.redact_card_keys(l.before, shift_keys) as b, app.redact_card_keys(l.after, shift_keys) as a
          from public.audit_log l where l.entity_type = 'pos_shift') r
    where a.id = r.id and (r.b is distinct from a.before or r.a is distinct from a.after)
    returning a.tenant_id
  )
  insert into pg_temp.tm_card_texts_masked select tenant_id, 'audit_log' from u;

  -- the masking is an event of its own, with counts and no values
  insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type, after)
  select tenant_id, 'system'::app.actor_kind, 'pos'::app.channel, 'pos.card_texts_masked',
         'pos_order', jsonb_object_agg(tbl, rows)
  from (select tenant_id, tbl, count(*) as rows from pg_temp.tm_card_texts_masked group by tenant_id, tbl) c
  group by tenant_id;

  select coalesce(jsonb_object_agg(tbl, rows), '{}') into counts
  from (select tbl, count(*) as rows from pg_temp.tm_card_texts_masked group by tbl) c;
  return counts;
end
$$;
revoke all on function app.mask_stored_card_texts() from public, anon, authenticated, service_role;

-- Run once, here, with the triggers that refuse these updates lifted by hand (no function we ship
-- may lift them, supabase/tests/50_exposure.test.sql) and put back before the migration ends.
-- One statement, so one transaction whatever the runner does: the lift, the masking and the restore
-- stand or fall together. One lock on every table it changes, taken first and with a limit: a push
-- in flight that holds some of them makes one side wait or give up (a deadlock is detected and one
-- side aborted, either can retry); run it when the POS is quiet.
do $mask$
begin
  set local lock_timeout = '30s';
  lock table public.pos_order, public.pos_check, public.pos_order_line, public.pos_order_event,
    public.pos_shift, public.sale_ticket, public.payment, public.audit_log
    in access exclusive mode;
  alter table public.audit_log disable trigger audit_log_no_row_mutation;
  alter table public.pos_order_event disable trigger no_row_mutation;
  alter table public.pos_check disable trigger guard_fixed_columns;
  alter table public.pos_order_line disable trigger guard_fact_update;
  perform app.mask_stored_card_texts();
  alter table public.audit_log enable trigger audit_log_no_row_mutation;
  alter table public.pos_order_event enable trigger no_row_mutation;
  alter table public.pos_check enable trigger guard_fixed_columns;
  alter table public.pos_order_line enable trigger guard_fact_update;
end
$mask$;
