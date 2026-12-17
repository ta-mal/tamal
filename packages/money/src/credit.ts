import type { Centavos, Check } from '@tamal/api-client';
import { cappedSum } from './cash';

/**
 * #1054 (proposed): what any check was paid above what it owes is a credit for the table. The
 * credit is taken off the checks that still owe, the checks of the split first (first check
 * first), then the dropped ones (`in_split: false`), so what is asked in all is never more than
 * the order owes. Whole centavos only, nothing is divided.
 */
export function creditOfChecks(checks: readonly Check[]): number {
  // #1061: stops at the money cap, so near it the sum never loses precision.
  return cappedSum(checks.map((check) => Math.max(0, 0 - check.totals.due) as Centavos));
}

export interface CreditShare {
  /** What the table's credit covers of the check's due. */
  taken: number;
  /** What the check still owes after it. */
  net: number;
}

/**
 * Each check's part of the credit: `taken` is what the credit covers of its due, `net` what it
 * still owes (#1054, #1058). Python's `net_dues` does the same on the shared vectors
 * `net_dues.json`; Cobrar, the QR checkout, the checks strip and the printed bill use this too,
 * so a guest and a cashier are asked the same.
 */
export function creditShares(checks: readonly Check[]): Map<string, CreditShare> {
  let credit = creditOfChecks(checks);
  const shares = new Map<string, CreditShare>();
  const ordered = [...checks].sort(
    (a, b) => Number(a.in_split === false) - Number(b.in_split === false) || a.seq - b.seq,
  );
  for (const check of ordered) {
    const due = Math.max(0, check.totals.due);
    const taken = Math.min(due, credit);
    credit -= taken;
    shares.set(check.id, { taken, net: due - taken });
  }
  return shares;
}

/** What each check still owes: its due, less its part of the credit. */
export function netDuesOf(checks: readonly Check[]): Map<string, number> {
  const net = new Map<string, number>();
  for (const [id, share] of creditShares(checks)) net.set(id, share.net);
  return net;
}
