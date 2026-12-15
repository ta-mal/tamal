-- #867 (follow-up of #862): no card number or CLABE stays in the database.
--
-- 1. SQL copies of the masking rules of tamal_pos_core.references (a pytest runs both over the same
--    texts): app.redact_card_text for one text, app.redact_card_json for a document or an audit
--    copy of one. Rule names: 'transfer' and 'note' mask only a group of whole digit words that is
--    a Luhn card number (13 to 19 digits) or a CLABE (18 digits, check digit); any other payment
--    method also masks a run of 16 digits or more and, past 12 digits in all, every digit but the
--    last four. A mask keeps the text's length and only turns characters into `*`.
--    The SQL copy treats a digit that is not ASCII after NFKC folding (other scripts) as a letter;
--    the Python rules count it, the push is what masks new data.
-- 2. app.is_mask_of and guard_fact_update: a stored payment's `reference` may change only to a
--    mask of itself (same length, digits turned into `*`).
-- 3. app.mask_stored_card_numbers(): masks what was stored before #862 and #867 in the payments,
--    orders, lines, events and cash movements AND in the audit_log copies of them, flags the
--    orders and movements it touched `reference_redacted`, and writes one audit_log row per
--    tenant, `pos.card_numbers_masked`, with row counts only. audit_log, pos_order_event and
--    pos_cash_movement are append-only: this file lifts their triggers by hand around the one
--    call (same transaction, put back right after; no function may do it, 50_exposure) and the
--    function changes nothing but digits into `*` and the flag. It is owner-only and safe to run
--    twice (the second run finds nothing).

create function app.card_luhn(p_digits text) returns boolean
language plpgsql immutable set search_path = ''
as $$
declare
  total int := 0;
  d int;
  doubled boolean := false;
begin
  for i in reverse char_length(p_digits) .. 1 loop
    d := substr(p_digits, i, 1)::int;
    if doubled then
      d := d * 2;
      if d > 9 then d := d - 9; end if;
    end if;
    total := total + d;
    doubled := not doubled;
  end loop;
  return total % 10 = 0;
end
$$;

create function app.card_clabe(p_digits text) returns boolean
language plpgsql immutable set search_path = ''
as $$
declare
  total int := 0;
  weights constant int[] := array[3, 7, 1];
begin
  if char_length(p_digits) <> 18 then
    return false;
  end if;
  for i in 0 .. 16 loop
    total := total + (substr(p_digits, i + 1, 1)::int * weights[i % 3 + 1]) % 10;
  end loop;
  return (10 - total % 10) % 10 = substr(p_digits, 18, 1)::int;
end
$$;

create function app.redact_card_text(p_rule text, p_text text) returns text
language plpgsql immutable set search_path = ''
as $$
declare
  by_length constant boolean := p_rule not in ('transfer', 'note');
  n int;
  m int;
  nw int := 0;
  fc text[] := '{}';   -- the folded characters (NFKC), and where each came from in the text
  fa int[] := '{}';
  ws int[] := '{}';    -- the words: first and last folded character, and whether all are digits
  we int[] := '{}';
  wd boolean[] := '{}';
  hit boolean[];
  folded text;
  pos int;
  a int;
  b int;
  w int;
  rs int;
  re int;
  s int;
  e int;
  k int;
  all_digits boolean;
  digits text;
  idx int[];
  run_idx int[];
  result text := '';
begin
  if p_text is null or p_text = '' then
    return p_text;
  end if;
  n := char_length(p_text);
  hit := array_fill(false, array[n]);
  for pos in 1 .. n loop
    folded := normalize(substr(p_text, pos, 1), nfkc);
    for k in 1 .. char_length(folded) loop
      fc := fc || substr(folded, k, 1);
      fa := fa || pos;
    end loop;
  end loop;
  m := coalesce(array_length(fc, 1), 0);

  a := 1;
  while a <= m loop
    if fc[a] ~ '^[[:alnum:]]$' then
      b := a;
      all_digits := true;
      while b <= m and fc[b] ~ '^[[:alnum:]]$' loop
        all_digits := all_digits and fc[b] ~ '^[0-9]$';
        b := b + 1;
      end loop;
      ws := ws || a;
      we := we || (b - 1);
      wd := wd || all_digits;
      nw := nw + 1;
      a := b;
    else
      a := a + 1;
    end if;
  end loop;

  w := 1;
  while w <= nw loop
    if not wd[w] then
      w := w + 1;
      continue;
    end if;
    rs := w;
    while w <= nw and wd[w] loop
      w := w + 1;
    end loop;
    re := w - 1;
    run_idx := '{}';
    for s in rs .. re loop
      for k in ws[s] .. we[s] loop
        run_idx := run_idx || k;
      end loop;
    end loop;
    if by_length and array_length(run_idx, 1) >= 16 then
      for k in 1 .. array_length(run_idx, 1) - 4 loop
        hit[fa[run_idx[k]]] := true;
      end loop;
    else
      for s in rs .. re loop
        idx := '{}';
        digits := '';
        for e in s .. re loop
          for k in ws[e] .. we[e] loop
            idx := idx || k;
            digits := digits || fc[k];
          end loop;
          exit when char_length(digits) > 19;
          if char_length(digits) >= 13 and (app.card_luhn(digits) or app.card_clabe(digits)) then
            for k in 1 .. array_length(idx, 1) - 4 loop
              hit[fa[idx[k]]] := true;
            end loop;
          end if;
        end loop;
      end loop;
    end if;
  end loop;

  if by_length then
    idx := '{}';
    for k in 1 .. m loop
      if fc[k] ~ '^[0-9]$' then
        idx := idx || k;
      end if;
    end loop;
    if coalesce(array_length(idx, 1), 0) > 12 then
      for k in 1 .. array_length(idx, 1) - 4 loop
        hit[fa[idx[k]]] := true;
      end loop;
    end if;
  end if;

  if not true = any (hit) then
    return p_text;
  end if;
  for pos in 1 .. n loop
    result := result || case when hit[pos] then '*' else substr(p_text, pos, 1) end;
  end loop;
  -- again, until nothing more is found (a mask can leave digits that join a neighbour's into a
  -- number); each pass only adds `*`, so it ends
  return app.redact_card_text(p_rule, result);
end
$$;

-- A document (or the part of one an audit row keeps), every free text masked: `note`, `void_note`
-- and `reversal_note` as a note, `reference` by the method beside it.
create function app.redact_card_json(p_doc jsonb) returns jsonb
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
        if k = 'changed_at' then
          result := result || jsonb_build_object(k, v);  -- clocks, not text
        elsif jsonb_typeof(v) = 'string' and k in ('note', 'void_note', 'reversal_note', 'description') then
          result := result || jsonb_build_object(k, app.redact_card_text('note', v #>> '{}'));
        elsif jsonb_typeof(v) = 'string' and k = 'reference' then
          result := result || jsonb_build_object(
            k, app.redact_card_text(coalesce(p_doc ->> 'method', 'other'), v #>> '{}'));
        else
          result := result || jsonb_build_object(k, app.redact_card_json(v));
        end if;
      end loop;
      return result;
    when 'array' then
      select coalesce(jsonb_agg(app.redact_card_json(x) order by n), '[]') into result
      from jsonb_array_elements(p_doc) with ordinality as t (x, n);
      return result;
    else
      return p_doc;
  end case;
end
$$;

-- Whether `p_new` is `p_old` with some digits turned into `*`: same length, every other character
-- the same.
create function app.is_mask_of(p_old text, p_new text) returns boolean
language sql immutable set search_path = ''
as $$
  select p_old is not null and p_new is not null
    and char_length(p_old) = char_length(p_new)
    and not exists (
      select 1 from generate_series(1, char_length(p_old)) i
      where substr(p_old, i, 1) <> substr(p_new, i, 1)
        and not (substr(p_new, i, 1) = '*'
                 -- a digit in any script (a number that is no letter) or a sign that folds to one
                 and ((substr(p_old, i, 1) ~ '^[[:alnum:]]$' and substr(p_old, i, 1) !~ '^[[:alpha:]]$')
                      or normalize(substr(p_old, i, 1), nfkc) ~ '[0-9]')))
$$;

-- As 20261205090000_pos_push_apply.sql (the live one), plus one more kind of argument:
--   'mask:col,col,...': these columns may change only to a mask of what they hold (app.is_mask_of)
create or replace function app.guard_fact_update() returns trigger
language plpgsql set search_path = ''
as $$
declare
  o constant jsonb := to_jsonb(old);
  n constant jsonb := to_jsonb(new);
  allowed text[] := array['updated_at', 'version'] || string_to_array(tg_argv[0], ',');
  earliest text[] := '{}';
  masked text[] := '{}';
  instant text;
  cols text[];
  col text;
begin
  for i in 1 .. tg_nargs - 1 loop
    if tg_argv[i] like 'mask:%' then
      masked := masked || string_to_array(substr(tg_argv[i], 6), ',');
      continue;
    end if;
    instant := split_part(tg_argv[i], ':', 1);
    cols := string_to_array(split_part(tg_argv[i], ':', 2), ',');
    if jsonb_typeof(o -> instant) = 'null'
       or (jsonb_typeof(n -> instant) <> 'null'
           and (n ->> instant)::timestamptz <= (o ->> instant)::timestamptz) then
      allowed := allowed || cols;
    else
      earliest := earliest || cols;
    end if;
  end loop;
  select k into col from jsonb_object_keys(n) k
  where (o -> k) is distinct from (n -> k) and not (k = any (allowed))
    and not (k = any (masked) and app.is_mask_of(o ->> k, n ->> k))
  order by k collate "C" limit 1;
  if col = any (earliest) then
    raise exception '%.% is kept: only an earlier one replaces it, and it is never cleared', tg_table_name, col
      using errcode = '42501', constraint = 'pos_document_refused';
  elsif col is not null then
    raise exception '%.% cannot change once written', tg_table_name, col using errcode = '42501', constraint = 'pos_document_refused';
  end if;
  return new;
end
$$;

-- A payment's reference may change once written only to a mask of itself (the push masks a card
-- number or a CLABE). As 20261216160000_pos_reference_redacted_flag.sql, with `mask:reference`
-- instead of any change to `reference`.
drop trigger guard_fact_update on public.pos_payment;
create trigger guard_fact_update before update on public.pos_payment
  for each row execute function app.guard_fact_update(
    '',
    'mask:reference',
    'reversal_at:reversal_at,reversal_by,reversal_authorized_by,reversal_authorization_proof,reversal_reason_code,reversal_note');

-- What was stored before. Returns the number of rows masked per table.
create function app.mask_stored_card_numbers() returns jsonb
language plpgsql set search_path = ''
as $$
declare
  counts jsonb := '{}';
  touched_orders uuid[] := '{}';
  touched_movements uuid[] := '{}';
  ids uuid[];
  n bigint;
begin
  create temporary table if not exists tm_card_masked (tenant_id uuid, tbl text) on commit drop;
  delete from pg_temp.tm_card_masked;

  with u as (
    update public.pos_payment p
    set reference = app.redact_card_text(p.method::text, p.reference),
        reversal_note = app.redact_card_text('note', p.reversal_note)
    where app.redact_card_text(p.method::text, p.reference) is distinct from p.reference
       or app.redact_card_text('note', p.reversal_note) is distinct from p.reversal_note
    returning p.tenant_id, p.order_id
  ), t as (insert into pg_temp.tm_card_masked select tenant_id, 'pos_payment' from u)
  select coalesce(array_agg(distinct order_id), '{}') into ids from u;
  touched_orders := touched_orders || ids;

  with u as (
    update public.pos_order_line l
    set note = app.redact_card_text('note', l.note),
        void_note = app.redact_card_text('note', l.void_note),
        discount = app.redact_card_json(l.discount)
    where app.redact_card_text('note', l.note) is distinct from l.note
       or app.redact_card_text('note', l.void_note) is distinct from l.void_note
       or app.redact_card_json(l.discount) is distinct from l.discount
    returning l.tenant_id, l.order_id
  ), t as (insert into pg_temp.tm_card_masked select tenant_id, 'pos_order_line' from u)
  select coalesce(array_agg(distinct order_id), '{}') into ids from u;
  touched_orders := touched_orders || ids;

  with u as (
    update public.pos_order_event e
    set note = app.redact_card_text('note', e.note)
    where app.redact_card_text('note', e.note) is distinct from e.note
    returning e.tenant_id, e.order_id
  ), t as (insert into pg_temp.tm_card_masked select tenant_id, 'pos_order_event' from u)
  select coalesce(array_agg(distinct order_id), '{}') into ids from u;
  touched_orders := touched_orders || ids;

  with u as (
    update public.pos_cash_movement m
    set note = app.redact_card_text('note', m.note),
        flags = app.in_flag_order(m.flags || array['reference_redacted'])
    where app.redact_card_text('note', m.note) is distinct from m.note
    returning m.tenant_id, m.id
  ), t as (insert into pg_temp.tm_card_masked select tenant_id, 'pos_cash_movement' from u)
  select coalesce(array_agg(id), '{}') into touched_movements from u;

  with u as (
    update public.pos_order o
    set note = app.redact_card_text('note', o.note),
        discount = app.redact_card_json(o.discount)
    where app.redact_card_text('note', o.note) is distinct from o.note
       or app.redact_card_json(o.discount) is distinct from o.discount
    returning o.tenant_id, o.id
  ), t as (insert into pg_temp.tm_card_masked select tenant_id, 'pos_order' from u)
  select coalesce(array_agg(id), '{}') into ids from u;
  touched_orders := touched_orders || ids;

  -- the orders whose text was masked (here or by a child row above) say so, like a push does
  update public.pos_order o
  set flags = app.in_flag_order(o.flags || array['reference_redacted'])
  where o.id = any (touched_orders) and not ('reference_redacted' = any (o.flags));

  -- the sales copy of a payment's reference (what the projection of a closed order writes)
  with u as (
    update public.payment y
    set provider_ref = app.redact_card_text(y.method::text, y.provider_ref)
    where app.redact_card_text(y.method::text, y.provider_ref) is distinct from y.provider_ref
    returning y.tenant_id
  )
  insert into pg_temp.tm_card_masked select tenant_id, 'payment' from u;

  -- a cash-out becomes an expense whose description is the movement's note
  with u as (
    update public.expense x
    set description = app.redact_card_text('note', x.description)
    where app.redact_card_text('note', x.description) is distinct from x.description
    returning x.tenant_id
  )
  insert into pg_temp.tm_card_masked select tenant_id, 'expense' from u;

  -- the audit copies: the document of an order, a cash movement or an expense as it was written or
  -- changed (each copy is worked out once)
  with u as (
    update public.audit_log a
    set before = r.b, after = r.a
    from (select l.id, app.redact_card_json(l.before) as b, app.redact_card_json(l.after) as a
          from public.audit_log l
          where l.entity_type in ('pos_order', 'pos_cash_movement', 'expense')) r
    where a.id = r.id and (r.b is distinct from a.before or r.a is distinct from a.after)
    returning a.tenant_id
  )
  insert into pg_temp.tm_card_masked select tenant_id, 'audit_log' from u;

  -- the masking is an event of its own, with counts and no values
  insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type, after)
  select tenant_id, 'system'::app.actor_kind, 'pos'::app.channel, 'pos.card_numbers_masked',
         'pos_order', jsonb_object_agg(tbl, rows)
  from (select tenant_id, tbl, count(*) as rows from pg_temp.tm_card_masked group by tenant_id, tbl) c
  group by tenant_id;

  select coalesce(jsonb_object_agg(tbl, rows), '{}') into counts
  from (select tbl, count(*) as rows from pg_temp.tm_card_masked group by tbl) c;
  return counts;
end
$$;
revoke all on function app.mask_stored_card_numbers() from public, anon, authenticated, service_role;
-- The guard trigger runs as whoever writes the row and has to call is_mask_of (a pure function).
grant execute on function app.is_mask_of(text, text) to service_role;

-- Run once, here, with the triggers that refuse these updates lifted by hand (no function we ship
-- may lift them, supabase/tests/50_exposure.test.sql) and put back before the migration ends. Called
-- with them in place, the function stops at the first append-only table.
-- One statement, so one transaction whatever the runner does: the lift, the masking and the restore
-- stand or fall together. One lock on every table it changes, taken first and with a limit: a push
-- in flight that holds some of them makes one side wait or give up (a deadlock is detected and one
-- side aborted, either can retry); run it when the POS is quiet.
do $mask$
begin
  set local lock_timeout = '30s';
  lock table public.pos_order, public.pos_order_line, public.pos_payment, public.pos_order_event,
    public.pos_cash_movement, public.expense, public.payment, public.audit_log
    in access exclusive mode;
  alter table public.audit_log disable trigger audit_log_no_row_mutation;
  alter table public.pos_order_event disable trigger no_row_mutation;
  alter table public.pos_cash_movement disable trigger no_row_mutation;
  alter table public.pos_payment disable trigger guard_fact_update;
  alter table public.pos_order_line disable trigger guard_fact_update;
  perform app.mask_stored_card_numbers();
  alter table public.audit_log enable trigger audit_log_no_row_mutation;
  alter table public.pos_order_event enable trigger no_row_mutation;
  alter table public.pos_cash_movement enable trigger no_row_mutation;
  alter table public.pos_payment enable trigger guard_fact_update;
  alter table public.pos_order_line enable trigger guard_fact_update;
end
$mask$;
