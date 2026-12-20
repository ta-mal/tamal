import type { RepeatResult } from '../../../local/orderRepeat';
import { PRINT_TIMEOUT_MS } from '../../../print/queue';
import { S } from '../../../strings';
import { sentRows, type TicketRow } from './lines';

/**
 * A sent round (#1241, design 08 section 5.2): the lines that went out in one "Enviar". Each
 * station's ticket is stamped on its own, a moment apart, so lines whose `sent_at` are within
 * this gap of the one before belong to the same round (proposed, recommended default: the
 * contract has no round id, and a new one would change it). A station is stamped only after its
 * own ticket answered, which may take the whole print timeout, so the gap is longer than that.
 */
export const ROUND_GAP_MS = PRINT_TIMEOUT_MS + 5_000;

export interface Round {
  /** When the round first went out (the earliest `sent_at`). */
  at: string;
  /** The ids of the lines that count in it: what "Repetir" copies. */
  lineIds: string[];
  /** The key of the first row of the round on the ticket: its header goes above it. */
  firstKey: string;
}

/** The rounds of an order, by the key of the row that opens each. */
export function roundsOf(rows: readonly TicketRow[]): Map<string, Round> {
  const sent = sentRows([...rows])
    .map((row) => ({ row, at: Date.parse(row.line.sent_at ?? '') }))
    .filter((each) => Number.isFinite(each.at))
    .sort((a, b) => a.at - b.at || a.row.line.id.localeCompare(b.row.line.id));
  const groups: { rows: TicketRow[]; last: number; first: string }[] = [];
  for (const { row, at } of sent) {
    const group = groups.at(-1);
    if (group !== undefined && at - group.last <= ROUND_GAP_MS) {
      group.rows.push(row);
      group.last = at;
    } else {
      groups.push({ rows: [row], last: at, first: row.line.sent_at ?? '' });
    }
  }
  const byKey = new Map<string, Round>();
  for (const group of groups) {
    const inTicketOrder = rows.filter((row) => group.rows.includes(row));
    const [first] = inTicketOrder;
    if (first === undefined) continue;
    byKey.set(first.key, {
      at: group.first,
      lineIds: inTicketOrder.map((row) => row.line.id),
      firstKey: first.key,
    });
  }
  return byKey;
}

/** The round that went out last: the one "otra ronda" means. */
export function latestRound(rounds: ReadonlyMap<string, Round>): Round | undefined {
  let latest: Round | undefined;
  for (const round of rounds.values()) {
    if (latest === undefined || Date.parse(round.at) > Date.parse(latest.at)) latest = round;
  }
  return latest;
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
