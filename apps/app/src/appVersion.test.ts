import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { versionFromNotes } from '../hosted/app-version';
import { APP_VERSION } from './api';

/**
 * #1369 item 2 (proposed, recommended default): an app that cannot read `split_mode: "by_seat"`
 * (contract 0.71 and older, app 0.1.x) must not sync once seats are used, so the server's least
 * app is 0.2.0, the first app that reads it; and the app this repo builds is never below the least
 * the server asks for.
 *
 * TM-1931: the server's least app is counted from the min_app notes
 * (`packages/api-contracts/src/tamal_contracts/changes/min_app/TM-<n>.md`), no longer typed in
 * render.yaml. A change that needs a newer app adds a note, whose line says what an older app gets
 * wrong; it adds no "is 0.x.0 or newer" test here, since its number is known only after merge.
 * The checks below stay as a floor.
 */
const root = path.resolve(__dirname, '../../..');
const least: string = versionFromNotes('min_app');
// What render.yaml still sets on the host: only a floor the server takes when it is higher.
const hostFloor = /key: TAMAL_MIN_APP_VERSION[^\n]*\n\s+value: ([\d.]+)/.exec(
  readFileSync(path.join(root, 'render.yaml'), 'utf8'),
)?.[1];

const numbers = (version: string): number[] => version.split('.').map(Number);
const atLeast = (version: string, floor: string): boolean => {
  const [a, b] = [numbers(version), numbers(floor)];
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const [x, y] = [a[i] ?? 0, b[i] ?? 0];
    if (x !== y) return x > y;
  }
  return true;
};

describe('the least app version the server asks for (#1369)', () => {
  it('is 0.2.0 or newer, so an app that cannot read a split by seat is stopped', () => {
    expect(least).toBeDefined();
    expect(atLeast(least, '0.2.0')).toBe(true);
  });

  // #1474 (proposed, recommended default): an app from before the waiter's cash hand-in (#1449)
  // reads a payment's `at_table` as plain drawer cash, so its cashier tablet would count a
  // waiter's cash as a shortage and close without asking for it; 0.3.0 is the first that knows.
  it('is 0.3.0 or newer, so a tablet that counts a waiter’s cash as drawer cash is stopped', () => {
    expect(atLeast(least, '0.3.0')).toBe(true);
  });

  // #1475, #1485 (proposed, recommended default): an app from before 0.4.0 reads every refund of
  // a waiter's cash as paid from her pocket and names no payments in a receipt, so its corte and
  // her "Por entregar" would differ from the server's after a refund; 0.4.0 is the first that knows.
  it('is 0.4.0 or newer, so a tablet that misreads a refund of a waiter’s cash is stopped', () => {
    expect(atLeast(least, '0.4.0')).toBe(true);
  });

  // #1487 (proposed, recommended default): an app from before 0.5.0 reads a receipt of a closed
  // corte's cash (`from_shift_id`) as a receipt of her cash in the open shift, so her Mi turno and
  // that shift's corte would differ from the server's; 0.5.0 is the first that knows.
  it('is 0.5.0 or newer, so a tablet that misreads a closed corte’s cash received later is stopped', () => {
    expect(atLeast(least, '0.5.0')).toBe(true);
  });

  // #1502 (proposed, recommended default): an app from before 0.6.0 reads a manager's write-off of
  // a closed corte's cash (`write_off`) as cash out of the drawer it was recorded in, and keeps
  // showing the cash as owed, so that drawer's count and her Mi turno would be wrong; 0.6.0 is the
  // first that knows.
  it('is 0.6.0 or newer, so a tablet that misreads a written-off closed corte’s cash is stopped', () => {
    expect(atLeast(least, '0.6.0')).toBe(true);
  });

  // #1511 (proposed, recommended default): an app from before 0.7.0 ignores a receipt another open
  // shift made of a waiter's cash (`from_shift_id` with `covers_payment_ids`): her Mi turno and her
  // shift's Caja keep showing it as owed, and its cashier could receive it a second time; 0.7.0 is
  // the first that knows.
  it('is 0.7.0 or newer, so a tablet that misreads cash received in another open shift is stopped', () => {
    expect(atLeast(least, '0.7.0')).toBe(true);
  });

  // #1547 (proposed, recommended default): an app from before 0.8.0 ignores a dish's `allergy`:
  // its Cocina screen and the kitchen ticket it prints show the dish with only its note, and a
  // line it copies (one more, "Repetir") loses the mark; 0.8.0 is the first that knows.
  it('is 0.8.0 or newer, so a tablet that drops a dish’s allergy is stopped', () => {
    expect(atLeast(least, '0.8.0')).toBe(true);
  });

  // #1576 (proposed, recommended default "propina-tuya"): an app from before 0.9.0 counts a
  // waiter's cash tips in what she hands in: her Mi turno, the cashier's "Recibir" (a receipt of
  // her tips the drawer does not expect, so the count reads over) and what a close leaves with
  // her would differ from the server's, and it never pays her card tips; 0.9.0 is the first that
  // knows.
  it('is 0.9.0 or newer, so a tablet that counts a waiter’s cash tips in her hand-in is stopped', () => {
    expect(atLeast(least, '0.9.0')).toBe(true);
  });

  // #1580 (proposed, recommended default): an app from before 0.10.0 ignores the server's
  // `unproven` mark (#1575): its Cocina, the waiter's order and the floor's tile count a forged
  // cook's "Listo" or "Revisado"; and it knows no manager's vouch (`event_vouched`). 0.10.0 is
  // the first that knows (0.9.0 is #1576's).
  it('is 0.10.0 or newer, so a tablet that trusts a forged kitchen event is stopped', () => {
    expect(atLeast(least, '0.10.0')).toBe(true);
  });

  // #1618 (proposed, recommended default): an app from before 0.11.0 does not read
  // `share_check_ids`: it bills a dish checks share whole to its first check, and a split it
  // saves would move the dish off the checks that share it. 0.11.0 is the first that reads it.
  it('is 0.11.0 or newer, so a tablet that bills a shared dish to one check is stopped', () => {
    expect(atLeast(least, '0.11.0')).toBe(true);
  });

  // #1673 (proposed, recommended default): an app from before 0.13.0 does not know a "Rehacer"
  // replaces a dish still open in Cocina: its Cocina shows the old ticket live beside the REHACER
  // (the cook makes both) while the paper says "REEMPLAZA al anterior", and its "Listo" on that
  // old ticket reads as the dish cooked. 0.13.0 is the first that knows (0.12.0 is claimed by
  // #1650).
  it('is 0.13.0 or newer, so a Cocina that shows a replaced dish as still to cook is stopped', () => {
    expect(atLeast(least, '0.13.0')).toBe(true);
  });

  // #1685 (proposed): an app from before 0.15.0 writes a "Lista para servir" of a dish a "Rehacer"
  // replaced without the REHACER it served (`served.data.remake_ids`), which now reads as the first
  // ticket served: that ticket would come back on Cocina as one to cook. 0.15.0 is the first that
  // names it (0.14.0 is claimed by #1684).
  it('is 0.15.0 or newer, so a served REHACER never brings back the ticket it replaced', () => {
    expect(atLeast(least, '0.15.0')).toBe(true);
  });

  // #1679 (proposed, recommended default "devolver-platillo"): an app from before 0.17.0 knows no
  // `dish_refunded`: its corte would miss the cash a refund took from the drawer (the expected
  // cash reads over) and its tips owed would count a tip given back. 0.17.0 is the first that
  // knows (0.15.0 is #1685's on main; 0.16.0 is claimed by #1650).
  it('is 0.17.0 or newer, so a tablet that misreads a dish refund’s cash is stopped', () => {
    expect(atLeast(least, '0.17.0')).toBe(true);
  });

  // #1693 (proposed, recommended default): a bar tab seated on a table after its cash tip was
  // rung into a drawer keeps that tip the drawer's (the table when it was paid). An app from
  // before 0.19.0 reads the table it has now: its "Por pagar a meseros" would list that tip and
  // a payout of it would be flagged `tip_not_theirs`. 0.19.0 is the first that reads it (0.18.0
  // and 0.21.0 are claimed by #1700 and #1650).
  it('is 0.19.0 or newer, so a seated tab never makes its drawer tip a waiter’s', () => {
    expect(atLeast(least, '0.19.0')).toBe(true);
  });

  // #1649 (proposed, recommended default "para-cuando"): an app from before 0.21.0 does not read
  // `pickup_at`: its Cocina shows a take-out for later the moment it is sent, so the kitchen cooks
  // it at once, and it never prints its ticket at the fire time. 0.21.0 is the first that holds it
  // (this PR held 0.12.0 and 0.16.0 until #1673's 0.13.0 and #1679's 0.17.0 merged first; 0.18.0
  // and 0.20.0 are named by open PRs #1700 and #1703, 0.19.0 is #1693's).
  it('is 0.21.0 or newer, so a tablet that cooks a take-out for later at once is stopped', () => {
    expect(atLeast(least, '0.21.0')).toBe(true);
  });

  // #1714 (proposed, recommended default "en-espera"): an app from before 0.26.0 does not read
  // `OrderLine.held`: it shows the mains another tablet held "En espera" as plain unsent dishes,
  // "Enviar (4)", and one tap sends them to the kitchen early. 0.26.0 is the first that keeps
  // them out of Enviar (0.23.0 is #1695's, 0.24.0 #1712's, app 0.25.0 #1703's).
  it('is 0.26.0 or newer, so a tablet that sends held mains with Enviar is stopped', () => {
    expect(atLeast(least, '0.26.0')).toBe(true);
  });

  // #1744 (proposed, recommended default "cortesia-por-plato"): an app from before 0.29.0 does
  // not read `Discount.qty`: a courtesy on 1 of 2 Gringas reads as both free there, so its bill,
  // its "Cobrar" and the totals it pushes are short one dish and the server flags them. 0.29.0 is
  // the first that frees only the units comped (0.27.0 is #1725's, 0.28.0 is #1728's).
  it('is 0.29.0 or newer, so a courtesy on some of a dish’s units is not read as all', () => {
    expect(atLeast(least, '0.29.0')).toBe(true);
  });

  // #1695 (proposed, recommended default): an app from before 0.23.0 divides every shared dish on
  // its own, so seats grouped by "Juntar cuentas" whose dishes leave odd centavos owe it other
  // amounts than on the server ($85.02 / $84.99 / $84.99 for three $85.00 dishes, not $85.00
  // each): it would charge the wrong part and push totals the server flags. 0.23.0 is the first
  // that divides them as one pool (0.21.0 is #1649's on main; 0.20.0 and 0.22.0 are claimed by
  // #1703 and #1715).
  it('is 0.23.0 or newer, so seats grouped to split equally owe the same on every tablet', () => {
    expect(atLeast(least, '0.23.0')).toBe(true);
  });

  // #1712 (proposed, recommended default "listo-por-platillo"): an app from before 0.24.0 reads a
  // dish taken back (`kitchen_recalled.data.line_ids`) as its whole "Listo" taken back: its Cocina
  // shows the ticket's other dishes as still to cook, its tile never says "Lista para servir" for
  // that ticket, and its Rehacer of a dish still done would replace it instead of being a REHACER
  // of its own. 0.24.0 is the first that reads it (0.23.0 is #1695's; this PR held 0.22.0 until
  // #1700 merged above it).
  it('is 0.24.0 or newer, so a dish taken back never takes back the rest of its ticket', () => {
    expect(atLeast(least, '0.24.0')).toBe(true);
  });

  // #1728 (proposed, recommended default "agotado-por-hoy"): the server ends a mark "Por hoy" at
  // the start of the next business day without rewriting the dish, so no pull carries the change;
  // an app from before 0.28.0 keeps showing such a dish "Agotado" (grey tile, refused additions)
  // the whole next day until someone marks it again. 0.28.0 is the first that ends it on the
  // server's clock (0.26.0 is #1717's, 0.27.0 is #1729's).
  it('is 0.28.0 or newer, so a dish agotado "por hoy" is for sale again the next day', () => {
    expect(atLeast(least, '0.28.0')).toBe(true);
  });

  // #1725 (proposed, recommended default "combo-por-estacion"): an app from before 0.27.0 ignores
  // the station of a combo's option (`LineModifier.station_id`): it sends the whole combo to the
  // dish's station, so Barra never hears about the drink; its Barra screen shows the whole combo,
  // and its Cocina screen and tile read the combo ready once Barra marks only the drink. 0.27.0 is
  // the first that sends and reads each part (0.25.0 is #1689's; 0.26.0 is open PR #1717's).
  it('is 0.27.0 or newer, so a combo’s drink always reaches Barra', () => {
    expect(atLeast(least, '0.27.0')).toBe(true);
  });

  // #1760 (proposed, recommended default "corrige-su-cajon"): an app from before 0.30.0 adds to
  // its drawer a correction that corrects nothing in it: one of a tip payout (#1758), of another
  // drawer's movement, of one it never got or the server refused, or a forged loop. Its "Efectivo
  // en caja ahora" and the "Debía haber" its close shows and prints would differ from the
  // server's corte, so the cashier counts against another number. 0.30.0 is the first that reads
  // them as the server does (0.28.0 is #1728's, 0.29.0 #1744's).
  it('is 0.30.0 or newer, so a correction that corrects nothing in a drawer never counts in it', () => {
    expect(atLeast(least, '0.30.0')).toBe(true);
  });

  // #1810 (proposed, recommended default "corregir-cambio"): an app from before 0.32.0 does not
  // know the event kind `change_corrected`: it adds none of a "Corregir cambio" to its drawer, so
  // its "Efectivo en caja ahora" and the "Debía haber" its close shows and prints would differ
  // from the server's corte once any tablet of the location corrected a change, and the cashier
  // counts against another number. 0.32.0 is the first that reads them as the server does.
  it('is 0.32.0 or newer, so a tablet that does not count a change correction in its drawer is stopped', () => {
    expect(atLeast(least, '0.32.0')).toBe(true);
  });

  // #1851 (proposed, recommended default "devolver-toda"): an app from before 0.36.0 cannot read
  // a refund with `whole_bill_id` (its reader refuses a key it does not know): it would count no
  // money as given back on that bill and offer "Devolver un platillo" again, a second refund the
  // server only flags. 0.36.0 is the first that reads the parts of a whole-bill refund as one
  // (0.33.0 and 0.35.0 are claimed by open PRs #1841 and #1836).
  it('is 0.36.0 or newer, so a bill given back whole is never offered again', () => {
    expect(atLeast(least, '0.36.0')).toBe(true);
  });

  // #1775 (proposed, recommended default, waiter loop r39): an app from before 0.41.0 ignores a
  // table's allergy (`table_allergy`): its Cocina and its kitchen paper show the table's dishes
  // with no allergy at all, and its "Revisado" names no table marks. 0.41.0 is the first that
  // shows it on every dish (0.36.0 is #1851's; open PRs claim up to 0.40.0).
  it('is 0.41.0 or newer, so a table’s allergy is on every dish in the kitchen', () => {
    expect(atLeast(least, '0.41.0')).toBe(true);
  });

  it('is never above the version of the app this repo builds', () => {
    expect(atLeast(APP_VERSION, least)).toBe(true);
  });
});

describe('the app version and the server’s least app, counted from one folder (TM-1931)', () => {
  it('are the same number: an app built with the server always meets its least', () => {
    expect(APP_VERSION).toBe(least);
    expect(APP_VERSION).toMatch(/^0\.\d+\.0$/);
  });

  it('never go below 0.41.0, the app main had when the notes replaced the typed numbers', () => {
    expect(atLeast(APP_VERSION, '0.41.0')).toBe(true);
  });

  it('keep the host’s floor in render.yaml at or below the app this repo builds', () => {
    // Above it, the server would answer 426 to every tablet running this very build.
    expect(hostFloor).toBeDefined();
    expect(atLeast(APP_VERSION, hostFloor ?? '999')).toBe(true);
  });

  it('never read package.json’s version, which stays 0.0.0 so nobody raises it by hand', () => {
    const pkg = JSON.parse(readFileSync(path.join(root, 'apps/app/package.json'), 'utf8')) as {
      version: string;
    };
    expect(pkg.version).toBe('0.0.0');
  });
});
