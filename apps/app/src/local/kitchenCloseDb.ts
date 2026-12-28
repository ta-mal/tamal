import {
  isApiError,
  type KitchenMarkResult,
  type KitchenState,
  type KitchenStateRequest,
  type KitchenStatus,
  type PinSession,
} from '@tamal/api-client';
import type { LocalDb, SqlStatement } from '../db/types';
import { markOfDoc, settleDoc } from './kitchenClose';

/**
 * #1837 (proposed, "ultima-llamada"): the location's kitchen mark as this tablet holds it, in
 * `local_state` (key `kitchen`, the server's `KitchenStatus` as JSON; none or `null`: open). The
 * snapshot and every pull write it (`apply.ts`), and so does the server's answer to a change made
 * here. It leaves with the location like the rest of `local_state`.
 */

const KEY = 'kitchen';

/** The statement that keeps `doc` (null: open, as from an older server). */
export function kitchenStatement(doc: KitchenStatus | null): SqlStatement {
  return {
    sql: `INSERT OR REPLACE INTO local_state (key, value) VALUES (?, ?)`,
    params: [KEY, JSON.stringify(doc)],
  };
}

/** What the tablet holds; null when open or unreadable. */
export async function readKitchen(db: LocalDb): Promise<KitchenStatus | null> {
  const [row] = await db.query(`SELECT value FROM local_state WHERE key = ?`, [KEY]);
  if (row === undefined) return null;
  try {
    const doc = JSON.parse(String(row.value)) as KitchenStatus | null;
    return doc !== null && typeof doc === 'object' && typeof doc.state === 'string' ? doc : null;
  } catch {
    return null;
  }
}

/** A counter that moves when this tablet wrote the kitchen itself (the screens read again). */
const listeners = new Set<() => void>();
let count = 0;
export const kitchenWrites = {
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getCount: (): number => count,
  bump: (): void => {
    count += 1;
    for (const listener of [...listeners]) listener();
  },
};

/** The one call a change makes: the app's client with the tablet's device token. */
export type KitchenCall = (body: KitchenStateRequest) => Promise<KitchenMarkResult>;

/** What Cocina asks for: the state and, for a last call, its minutes. */
export interface KitchenAsk {
  state: KitchenState;
  minutes?: number;
}

/** Why a change did not go: no network, not allowed, or the server's own words (422). */
export type KitchenRefusal =
  | { kind: 'offline' }
  | { kind: 'forbidden' }
  | { kind: 'said'; message: string }
  | { kind: 'failed' };

export function kitchenRefusal(error: unknown): KitchenRefusal {
  if (!isApiError(error)) return { kind: 'failed' };
  if (error.unreachable || error.status === 503) return { kind: 'offline' };
  if (error.status === 403) return { kind: 'forbidden' };
  if (error.status === 422 && error.messageEs !== '') {
    return { kind: 'said', message: error.messageEs };
  }
  return { kind: 'failed' };
}

/**
 * Asks the server for a change of the kitchen with the PIN session of the person at the screen
 * (`pos.sold_out`). No offline queue: the screen says it did not go and shows what stands. The
 * mark's clock is `serverNowMs` (this tablet's estimate of the server's clock), never before the
 * PIN session started (the server would refuse it) and always after the mark the tablet holds,
 * so "Deshacer" or "Reabrir" right after a change never ties with it (a tie keeps the closer one).
 * The answer (applied or not) is what stands, kept with the pull's rule.
 */
export async function setKitchen(
  db: LocalDb,
  call: KitchenCall,
  ask: KitchenAsk,
  session: PinSession,
  serverNowMs: number,
): Promise<KitchenMarkResult> {
  const held = await readKitchen(db);
  const last = markOfDoc(held);
  let changedMs = Math.max(Math.floor(serverNowMs), Date.parse(session.started_at));
  if (last !== null && changedMs <= Date.parse(last.changedAt)) {
    changedMs = Date.parse(last.changedAt) + 1;
  }
  const answer = await call({
    state: ask.state,
    ...(ask.state === 'last_call' && ask.minutes !== undefined ? { minutes: ask.minutes } : {}),
    changed_at: new Date(changedMs).toISOString(),
    pin_session: session,
  });
  const standing: KitchenStatus = {
    state: answer.state,
    changed_at: answer.changed_at ?? null,
    minutes: answer.minutes ?? null,
    closes_at: answer.closes_at ?? null,
    ends_at: answer.ends_at ?? null,
    by: answer.by ?? null,
  };
  await db.batch([kitchenStatement(settleDoc(await readKitchen(db), standing))]);
  kitchenWrites.bump();
  return answer;
}
