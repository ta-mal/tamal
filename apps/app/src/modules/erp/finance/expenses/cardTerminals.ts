/** The pure rules of Finanzas › Gastos y nómina › Terminales (#1400). */
import {
  decimal,
  type CardTerminal,
  type CardTerminalCreate,
  type CardTerminalUpdate,
} from '@tamal/api-client';
import { LEDGER_ES as T } from './ledgerStrings';
import { shortDate } from './payroll';

export interface TerminalForm {
  name: string;
  fee: string;
  from: string;
  endsOn: string;
}

/** "3,4" to "3.4": a percentage from 0 to 100 with at most 4 decimals, or null. */
export function parseFee(text: string): string | null {
  const word = text.trim().replace(',', '.');
  if (!/^\d{1,3}(\.\d{1,4})?$/.test(word) || Number(word) > 100) return null;
  return String(Number(word));
}

export function terminalCreateBody(f: TerminalForm, place: string): CardTerminalCreate {
  return {
    location_id: place,
    name: f.name.trim(),
    fee_pct: decimal(parseFee(f.fee) ?? ''),
    starts_on: f.from,
    ...(f.endsOn === '' ? {} : { ends_on: f.endsOn }),
  };
}

/** The row's `version` and only the fields that changed. */
export function terminalUpdateBody(old: CardTerminal, f: TerminalForm): CardTerminalUpdate {
  const name = f.name.trim();
  const fee = parseFee(f.fee) ?? old.fee_pct;
  return {
    version: old.version,
    ...(name !== old.name ? { name } : {}),
    ...(Number(fee) !== Number(old.fee_pct) ? { fee_pct: decimal(fee) } : {}),
    ...(f.from !== old.starts_on ? { starts_on: f.from } : {}),
    ...(f.endsOn !== (old.ends_on ?? '') ? { ends_on: f.endsOn === '' ? null : f.endsOn } : {}),
  };
}

const ended = (t: CardTerminal, today: string) => t.ends_on != null && t.ends_on < today;

/** "desde 1 mar", and its last day when it has one. */
export function terminalWhen(t: CardTerminal, today: string): string[] {
  const since = `${T.terminals.since} ${shortDate(t.starts_on)}`;
  if (t.ends_on == null) return [since];
  const word = ended(t, today) ? T.terminals.ended : T.terminals.ends;
  return [since, `${word} ${shortDate(t.ends_on)}`];
}

/** By branch; in each, the ones in use before the ended ones, then by name. */
export function byBranch(
  rows: readonly CardTerminal[],
  placeName: (id: string) => string,
  today: string,
): CardTerminal[] {
  return [...rows].sort(
    (a, b) =>
      placeName(a.location_id).localeCompare(placeName(b.location_id), 'es-MX') ||
      Number(ended(a, today)) - Number(ended(b, today)) ||
      a.name.localeCompare(b.name, 'es-MX'),
  );
}
