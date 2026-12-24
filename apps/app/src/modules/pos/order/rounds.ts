import type { RepeatResult } from '../../../local/orderRepeat';
import { PRINT_TIMEOUT_MS } from '../../../print/queue';
import { S } from '../../../strings';
import { sentRows, type TicketRow } from './lines';

/**
 * A sent round (#1241, design 08 section 5.2): the lines that went out in one "Enviar". Each
 * station's ticket is stamped on its own, a moment apart, so lines whose `sent_at` are within
 * this gap of the one before belong to the same round. Only for lines with no `round_id` (#1261:
 * lines sent since contract v0.64.0 carry one). A station is stamped only after its own ticket
 * answered, which may take the whole print timeout, so the gap is longer than that.
 */
export const ROUND_GAP_MS = PRINT_TIMEOUT_MS + 5_000;

export interface Round {
  /** When the round first went out (the earliest `sent_at`). */
  at: string;
  /** When its last line was stamped, in ms: tells apart rounds that first went out together. */
  last: number;
  /** The ids of the lines that count in it: what "Repetir" copies. */
  lineIds: string[];
  /** The key of the first row of the round on the ticket: its header goes above it. */
  firstKey: string;
}

interface Group {
  rows: TicketRow[];
  first: string;
  last: number;
}

/**
 * The rounds of an order, by the key of the row that opens each. Since #1261 a line carries the
 * id of the round it went out in (`round_id`, one per "Enviar", all its stations): the lines of
 * one id are one round, however far apart their stations stamped them, and two taps in the same
 * minute are two rounds. Lines with no id (sent before it existed, or by an older device) are
 * grouped by the time of `sent_at` as before, and never join a round that has an id.
 */
export function roundsOf(rows: readonly TicketRow[]): Map<string, Round> {
  const sent = sentRows([...rows])
    .map((row) => ({ row, at: Date.parse(row.line.sent_at ?? '') }))
    .filter((each) => Number.isFinite(each.at))
    .sort((a, b) => a.at - b.at || a.row.line.id.localeCompare(b.row.line.id));
  const groups: Group[] = [];
  const byRound = new Map<string, Group>();
  let timed: Group | undefined;
  for (const { row, at } of sent) {
    const roundId = row.line.round_id;
    if (roundId != null) {
      const group = byRound.get(roundId);
      if (group === undefined) {
        const made = { rows: [row], last: at, first: row.line.sent_at ?? '' };
        byRound.set(roundId, made);
        groups.push(made);
      } else {
        group.rows.push(row);
        group.last = at;
      }
    } else if (timed !== undefined && at - timed.last <= ROUND_GAP_MS) {
      timed.rows.push(row);
      timed.last = at;
    } else {
      timed = { rows: [row], last: at, first: row.line.sent_at ?? '' };
      groups.push(timed);
    }
  }
  const byKey = new Map<string, Round>();
  for (const group of groups) {
    const inTicketOrder = rows.filter((row) => group.rows.includes(row));
    const [first] = inTicketOrder;
    if (first === undefined) continue;
    byKey.set(first.key, {
      at: group.first,
      last: group.last,
      lineIds: inTicketOrder.map((row) => row.line.id),
      firstKey: first.key,
    });
  }
  return byKey;
}

/**
 * The rows with the sent ones gathered by round (oldest round first), the ones still to send
 * last: a round's header then stands above exactly the dishes its "Repetir" brings back, even
 * when a dish added before an earlier send was held back and went out with a later one (#1261).
 * The order inside a round is the ticket's own.
 */
export function inRoundOrder(
  rows: readonly TicketRow[],
  rounds: ReadonlyMap<string, Round>,
): TicketRow[] {
  const ordered = [...rounds.values()].sort(
    (a, b) => Date.parse(a.at) - Date.parse(b.at) || a.last - b.last,
  );
  const place = new Map<string, number>();
  ordered.forEach((round, index) => {
    for (const lineId of round.lineIds) place.set(lineId, index);
  });
  const rank = (row: TicketRow): number => place.get(row.line.id) ?? ordered.length;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => rank(a.row) - rank(b.row) || a.index - b.index)
    .map(({ row }) => row);
}

/**
 * The round that went out last: the one "otra ronda" means. The latest first send wins; two
 * rounds sent at one instant (two tablets) are told apart by their later last send, then by the
 * smaller id of their first line, so every tablet picks the same one.
 */
export function latestRound(rounds: ReadonlyMap<string, Round>): Round | undefined {
  let latest: Round | undefined;
  for (const round of rounds.values()) {
    if (latest === undefined || laterThan(round, latest)) latest = round;
  }
  return latest;
}

function laterThan(a: Round, b: Round): boolean {
  const byAt = Date.parse(a.at) - Date.parse(b.at);
  if (byAt !== 0) return byAt > 0;
  if (a.last !== b.last) return a.last > b.last;
  return (a.lineIds[0] ?? '').localeCompare(b.lineIds[0] ?? '') < 0;
}

/** The names as a sentence part: "A", "A y B", "A, B y C". */
function listOf(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} y ${names.at(-1) ?? ''}`;
}

/** What the waiter reads after "Repetir": what came back and what could not. */
export function repeatNotice(result: Pick<RepeatResult, 'pieces' | 'skipped'>): string {
  const t = S.pos.ticket.repeat;
  const parts = [result.pieces > 0 ? t.done(result.pieces) : t.none];
  for (const why of ['sold_out', 'gone', 'other'] as const) {
    const names = result.skipped.filter((each) => each.why === why).map((each) => each.name);
    if (names.length > 0) parts.push(t[why](listOf(names), names.length));
  }
  return `${parts.join('. ')}.`;
}
