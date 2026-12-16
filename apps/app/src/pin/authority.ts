import type { Permission, PosStaff } from '@tamal/api-client';
import type { Tablet } from '../device/tablet';
import { fromBase64 } from '../lib/bytes';
import { assertCheckable, checkPin, type PinKeys, UnsupportedVerifierError } from './pinCrypto';
import { type Clock, readClock, triesLeft, waitLeft } from './throttle';

/**
 * A manager's PIN typed on this tablet to allow one thing (#168): which people may, and the
 * check of what was typed. It counts wrong tries under the same lock and count as the lock
 * screen (`Tablet.startTry`), so the void sheet is no way round the limit on guesses.
 * A right PIN gives the proof key, for the one proof the caller makes and then forgets.
 */
export type Asked =
  | { kind: 'ok'; keys: PinKeys }
  | { kind: 'wrong'; triesLeft: number; waitMs: number }
  | { kind: 'blocked'; waitMs: number }
  | { kind: 'cantCheck' };

export interface Authority {
  /** Active people with a PIN whose role may void (`pos.void`), in the order of the snapshot. */
  managers: readonly PosStaff[];
  /** The same for reopening a closed check (`pos.reopen`, #727). */
  reopeners: readonly PosStaff[];
  /** The same for an open price under the dish's floor (`pos.discount`, #750). */
  priceApprovers: readonly PosStaff[];
  /** The same for a cash movement by a person without `pos.cash_movement` (#1028). */
  cashApprovers: readonly PosStaff[];
  /** Milliseconds this person must still wait before a PIN may be tried; 0 when none. */
  waitOf(person: PosStaff): Promise<number>;
  /** `digits` is zeroed here, whatever happens. */
  ask(person: PosStaff, digits: number[]): Promise<Asked>;
}

type Counter = Pick<Tablet, 'startTry' | 'clearTries' | 'readTries'>;

export function createAuthority(
  counter: Counter,
  staff: readonly PosStaff[] | null,
  verifierKeyB64: string,
  clock: () => Clock = readClock,
): Authority {
  const holding = (permission: Permission) =>
    (staff ?? []).filter(
      (p) => p.is_active && p.pin !== null && p.permissions.includes(permission),
    );
  return {
    managers: holding('pos.void'),
    reopeners: holding('pos.reopen'),
    priceApprovers: holding('pos.discount'),
    cashApprovers: holding('pos.cash_movement'),
    async waitOf(person) {
      const at = clock();
      return waitLeft(await counter.readTries(person.id, at), at);
    },
    async ask(person, digits) {
      const verifier = person.pin;
      try {
        if (verifier === null) return { kind: 'cantCheck' };
        assertCheckable(verifier); // a PIN this tablet cannot check never costs a try
        const at = clock();
        const turn = await counter.startTry(person.id, at);
        if (turn.blocked) return { kind: 'blocked', waitMs: waitLeft(turn.tries, at) };
        const keys = await checkPin(digits, verifier, fromBase64(verifierKeyB64));
        if (keys === null) {
          return {
            kind: 'wrong',
            triesLeft: triesLeft(turn.tries),
            waitMs: waitLeft(turn.tries, at),
          };
        }
        try {
          await counter.clearTries(person.id);
        } catch (error) {
          keys.proofKey.fill(0);
          throw error;
        }
        return { kind: 'ok', keys };
      } catch (error) {
        if (error instanceof UnsupportedVerifierError) return { kind: 'cantCheck' };
        throw error;
      } finally {
        digits.fill(0);
      }
    },
  };
}
