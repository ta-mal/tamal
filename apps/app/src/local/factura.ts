import { type FacturaRequestAck, type FacturaRequestIn, isApiError } from '@tamal/api-client';
import type { LocalDb } from '../db/types';
import { FACTURA_ES } from '../modules/pos/facturaStrings';

/**
 * #1904 (proposed, "nota-factura"): a guest asks for a factura at the table. The waiter types
 * the RFC and the email; they are saved on the tablet (offline too) in `factura_request` and sent
 * after the sales (`push.ts`). A manager makes the factura later and marks it done in Caja.
 *
 * Personal data (RFC, email, name, postal code): kept only in `doc` until the server answers,
 * never logged, never in an error, never read back to a screen. Once the server has it (or
 * refused it for good) `doc` is NULL and the tablet keeps only "a factura was asked for this
 * check".
 *
 * The format rules below are the contract's (`tamal_contracts.factura`): the tablet guides the
 * waiter, the server only flags.
 */

export const GENERIC_RFCS: ReadonlySet<string> = new Set(['XAXX010101000', 'XEXX010101000']);

// ASCII digits only; month 01-12, day 01-31 (the day is not checked against the month).
const DATE = '[0-9]{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01])';
const RFC_MORAL = new RegExp(`^[A-ZÑ&]{3}${DATE}[A-Z0-9]{3}$`);
const RFC_FISICA = new RegExp(`^[A-ZÑ&]{4}${DATE}[A-Z0-9]{3}$`);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const POSTAL = /^[0-9]{5}$/;
const EMAIL_MAX = 254;

/** An RFC as the server keeps it: no spaces, upper case. */
export function normalizeRfc(raw: string): string {
  return raw.replace(/\s+/g, '').toUpperCase();
}

/** The words of what is wrong with the RFC typed, or null when it passes. */
export function rfcProblem(raw: string): string | null {
  const rfc = normalizeRfc(raw);
  return RFC_MORAL.test(rfc) || RFC_FISICA.test(rfc) ? null : FACTURA_ES.rfcProblem;
}

/** The words of what is wrong with the email typed, or null. */
export function emailProblem(raw: string): string | null {
  const email = raw.trim();
  return email.length <= EMAIL_MAX && EMAIL.test(email) ? null : FACTURA_ES.emailProblem;
}

/** The postal code is optional: blank passes; else exactly five digits. */
export function postalProblem(raw: string): string | null {
  const code = raw.trim();
  return code === '' || POSTAL.test(code) ? null : FACTURA_ES.postalProblem;
}

/** The RFC is SAT's generic one ("público en general" or "extranjero"): valid, but no good to deduct. */
export function isGenericRfc(raw: string): boolean {
  return GENERIC_RFCS.has(normalizeRfc(raw));
}

export interface FacturaInput {
  orderId: string;
  /** The check the guest asked for, or null for the whole order. */
  checkId: string | null;
  rfc: string;
  email: string;
  name?: string | undefined;
  postalCode?: string | undefined;
  taxRegime?: string | undefined;
  /** The staff member at the tablet. */
  requestedBy: string;
  nowMs?: number;
}

const blankToNull = (text: string | undefined): string | null => {
  const trimmed = text?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
};

/**
 * Writes the request in one statement and returns its device-made id. A value that does not pass
 * is refused with a message that carries none of what was typed.
 */
export async function askFactura(db: LocalDb, input: FacturaInput): Promise<string> {
  if (rfcProblem(input.rfc) !== null || emailProblem(input.email) !== null) {
    throw new Error('The RFC or the email does not pass.');
  }
  if (postalProblem(input.postalCode ?? '') !== null)
    throw new Error('The postal code does not pass.');
  const id = crypto.randomUUID();
  const at = input.nowMs ?? Date.now();
  const body: FacturaRequestIn = {
    order_id: input.orderId,
    check_id: input.checkId,
    rfc: normalizeRfc(input.rfc),
    email: input.email.trim(),
    name: blankToNull(input.name),
    postal_code: blankToNull(input.postalCode),
    tax_regime: blankToNull(input.taxRegime),
    requested_at: new Date(at).toISOString(),
    requested_by: input.requestedBy,
  };
  await db.batch([
    {
      sql: `INSERT INTO factura_request (id, order_id, check_id, doc, queued_at)
            VALUES (?, ?, ?, ?, ?)`,
      params: [id, input.orderId, input.checkId, JSON.stringify(body), at],
    },
  ]);
  return id;
}

/**
 * Whether a factura was asked for this check (null: the whole order). Never reads the data. This
 * tablet's own request, or (TM-2325) a `factura_requested` event on the order, which any tablet
 * may have written and the sync brought here: `data.check_id` is the check, or null (or left out)
 * for the whole order.
 */
export async function facturaAsked(
  db: LocalDb,
  orderId: string,
  checkId: string | null,
): Promise<boolean> {
  const rows = await db.query(
    `SELECT 1 AS found FROM factura_request WHERE order_id = ? AND check_id IS ?
     UNION ALL
     SELECT 1 AS found FROM pos_order o, json_each(o.doc, '$.events') e
      WHERE o.id = ? AND json_extract(e.value, '$.kind') = 'factura_requested'
        AND json_extract(e.value, '$.data.check_id') IS ?
     LIMIT 1`,
    [orderId, checkId, orderId, checkId],
  );
  return rows.length > 0;
}

/** The one call: the app's client with the tablet's device token. */
export type FacturaCall = (id: string, body: FacturaRequestIn) => Promise<FacturaRequestAck>;

/**
 * A 4xx about this very request is final; a 401 (the token), 404, 408 and 429 pass, so it waits.
 * The PUT never answers 404 for a request: an id the server holds for another place is a 200
 * `unchanged`. A 404 (`not_found`) therefore means the route is not deployed yet, and the request
 * waits for it.
 */
function refusal(error: unknown): boolean {
  return (
    isApiError(error) &&
    error.status >= 400 &&
    error.status < 500 &&
    ![401, 404, 408, 429].includes(error.status)
  );
}

/**
 * Sends the requests that wait, oldest first, one at a time. A 200 (applied or unchanged) is the
 * server's word: the data is wiped from the tablet and the send time kept. A final 4xx wipes it
 * too (it will never be taken; the tablet still knows a factura was asked). Anything else (no
 * network, a busy server, a 401) stops here and throws: it waits for the next cycle.
 */
export async function pushFacturas(
  db: LocalDb,
  put: FacturaCall,
  now: () => number = Date.now,
): Promise<void> {
  const waiting = await db.query(
    `SELECT id, doc FROM factura_request WHERE doc IS NOT NULL ORDER BY queued_at, id`,
  );
  for (const row of waiting) {
    const id = String(row.id);
    let body: FacturaRequestIn | null;
    try {
      body = JSON.parse(String(row.doc)) as FacturaRequestIn;
    } catch {
      body = null; // unreadable: it can never be sent
    }
    let sent = false;
    if (body !== null) {
      try {
        await put(id, body);
        sent = true;
      } catch (error) {
        if (!refusal(error)) throw error;
      }
    }
    await db.batch([
      {
        sql: `UPDATE factura_request SET doc = NULL, sent_at = ? WHERE id = ?`,
        params: [sent ? now() : null, id],
      },
    ]);
  }
}
