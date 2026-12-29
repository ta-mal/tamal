import type { TicketRow } from './lines';

/**
 * TM-1935 (proposed, recommended default, waiter loop r80): who rang a round. The line already
 * stores its creator (`created_by`), so the ticket reads it from the names this tablet holds; no
 * new data. Only first names are shown (staff privacy). A round all of one person says that name
 * in its header; a round with lines of several people says every name there and puts each line's
 * name under that line, so a dish is never credited to the wrong one.
 */

/** "Ana García" is "Ana". */
export function firstNameOf(name: string): string {
  return name.trim().split(/\s+/)[0] ?? '';
}

/** "A", "A y B", "A, B y C". */
function listOf(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} y ${names.at(-1) ?? ''}`;
}

export interface RoundWho {
  /** The names for the round's header ("Ana", "Ana y Beto"); null when no name is known. */
  header: string | null;
  /** The name under each line, only when the round holds lines of more than one person. */
  byLine: ReadonlyMap<string, string>;
}

const NOBODY: RoundWho = { header: null, byLine: new Map() };

/**
 * The people of a round, in the order their first line comes. Two people who share a first name
 * are told apart by their full names; someone the staff list no longer names is left out.
 */
export function roundWho(
  rows: readonly TicketRow[],
  lineIds: readonly string[],
  names: Readonly<Record<string, string>>,
): RoundWho {
  const ids = new Set(lineIds);
  const mine = rows.filter((row) => ids.has(row.line.id));
  const people: string[] = [];
  for (const row of mine) {
    if (!people.includes(row.line.created_by)) people.push(row.line.created_by);
  }
  const known = people.filter((id) => (names[id] ?? '').trim() !== '');
  if (known.length === 0) return NOBODY;
  const firsts = known.map((id) => firstNameOf(names[id] ?? ''));
  const shown = new Map(
    known.map((id, i) => {
      const first = firsts[i] ?? '';
      const clash = firsts.filter((each) => each === first).length > 1;
      return [id, clash ? (names[id] ?? '').trim() : first];
    }),
  );
  const header = listOf(known.map((id) => shown.get(id) ?? ''));
  if (people.length < 2) return { header, byLine: new Map() };
  const byLine = new Map<string, string>();
  for (const row of mine) {
    const name = shown.get(row.line.created_by);
    if (name !== undefined) byLine.set(row.line.id, name);
  }
  return { header, byLine };
}
