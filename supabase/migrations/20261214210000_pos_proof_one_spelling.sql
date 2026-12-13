-- TM-655 (#655, follow-up of #626): a stored proof has the one spelling the contract takes.
--
-- A proof is 32 bytes in base64: 43 letters and '='. The 43rd letter carries 4 bits of the last
-- byte and 2 spare bits, so four letters spell the same proof. Since contract v0.30.1 the
-- models (`tamal_contracts.pos.Proof`) take only the letter an encoder writes, the spare bits
-- zero (one of AEIMQUYcgkosw048); the database still took any of the four. A row stored with
-- another spelling would fail the models when the server loads its order, which is then read as
-- broken and every push of it refused (`out_of_range`).
--
-- First, every proof stored with another spelling is written as the encoder spells it: the same
-- 32 bytes, so the same proof (decode ignores the spare bits, encode writes them zero; the
-- pgTAP test 41 checks that). No tablet has synced yet, so none is expected. Proofs are fixed
-- once written (`guard_fact_update`, `no_row_mutation`): those triggers are off for that one
-- statement each, inside this migration's transaction, and the sync triggers stay on, so a
-- changed line or payment reaches every tablet on its next pull. Then each check takes only
-- the one spelling.

alter table public.pos_order_line disable trigger guard_fact_update;
update public.pos_order_line
   set void_authorization_proof = encode(decode(void_authorization_proof, 'base64'), 'base64')
 where void_authorization_proof !~ '^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$';
alter table public.pos_order_line enable trigger guard_fact_update;

alter table public.pos_payment disable trigger guard_fact_update;
update public.pos_payment
   set reversal_authorization_proof = encode(decode(reversal_authorization_proof, 'base64'), 'base64')
 where reversal_authorization_proof !~ '^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$';
alter table public.pos_payment enable trigger guard_fact_update;

alter table public.pos_order_event disable trigger no_row_mutation;
update public.pos_order_event
   set authorization_proof = encode(decode(authorization_proof, 'base64'), 'base64')
 where authorization_proof !~ '^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$';
alter table public.pos_order_event enable trigger no_row_mutation;

alter table public.pos_cash_movement disable trigger no_row_mutation;
update public.pos_cash_movement
   set authorization_proof = encode(decode(authorization_proof, 'base64'), 'base64')
 where authorization_proof !~ '^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$';
alter table public.pos_cash_movement enable trigger no_row_mutation;

alter table public.pos_pin_session disable trigger no_row_mutation;
update public.pos_pin_session
   set proof = encode(decode(proof, 'base64'), 'base64')
 where proof !~ '^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$';
alter table public.pos_pin_session enable trigger no_row_mutation;

alter table public.pos_order_line
  drop constraint pos_order_line_void_authorization_proof_check,
  add constraint pos_order_line_void_authorization_proof_check
    check (void_authorization_proof ~ '^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$');
alter table public.pos_payment
  drop constraint pos_payment_reversal_authorization_proof_check,
  add constraint pos_payment_reversal_authorization_proof_check
    check (reversal_authorization_proof ~ '^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$');
alter table public.pos_order_event
  drop constraint pos_order_event_authorization_proof_check,
  add constraint pos_order_event_authorization_proof_check
    check (authorization_proof ~ '^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$');
alter table public.pos_cash_movement
  drop constraint pos_cash_movement_authorization_proof_check,
  add constraint pos_cash_movement_authorization_proof_check
    check (authorization_proof ~ '^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$');
alter table public.pos_pin_session
  drop constraint pos_pin_session_proof_check,
  add constraint pos_pin_session_proof_check
    check (proof ~ '^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$');
