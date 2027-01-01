import type { Permission, PosStaff } from '@tamal/api-client';
import type { Tablet } from '../device/tablet';
import { fromBase64 } from '../lib/bytes';
import { assertCheckable, checkPin, type PinKeys, UnsupportedVerifierError } from './pinCrypto';
import { type Clock, nextWaitMs, readClock, triesLeft, waitLeft } from './throttle';

/**
 * A manager's PIN typed on this tablet to allow one thing (#168): which people may, and the
 * check of what was typed. Wrong tries are counted under the same lock as the lock screen's
 * (`Tablet.startTry`) but on the person's count for sheets (`sheetCount`, #2190), never on their
 * sign-in count: guesses in a waiter's sheet lock that person's sheet entry, not their sign-in.
 * The sign-in lock still holds: a person waiting at sign-in is not tested here either.
 * A right PIN gives the proof key, for the one proof the caller makes and then forgets.
 */
export type Asked =
  | { kind: 'ok'; keys: PinKeys }
  | { kind: 'wrong'; triesLeft: number; waitMs: number }
  | { kind: 'blocked'; waitMs: number }
  | { kind: 'cantCheck' };

/** `askAny`: the same answers, and a right PIN names whose it was. */
export type AskedAny =
  Exclude<Asked, { kind: 'ok' }> | { kind: 'ok'; person: PosStaff; keys: PinKeys };

/**
 * The tablet's one count of wrong PINs typed with nobody named (`askAny`). A PIN checked against
 * every approver is a guess at each of them, so the pad has one count of its own: five wrong in
 * a row make it wait a minute, as a person's count does.
 */
export const ANY_APPROVER_COUNT = 'any-approver';

/**
 * #2190: a person's count of wrong PINs typed for them in a sheet (`ask`), apart from their
 * sign-in count (`tries:<id>`). Only their own right PIN in a sheet clears it.
 */
export const sheetCount = (personId: string): string => `sheet:${personId}`;

/** A new PIN for a person (a manager's reset) ends both their counts: sign-in and sheets. */
export async function clearPersonTries(
  counter: Pick<Tablet, 'clearTries'>,
  personId: string,
): Promise<void> {
  await counter.clearTries(personId);
  await counter.clearTries(sheetCount(personId));
}

/**
 * Who a PIN typed with nobody named can belong to (#1216, design 5.6): when every approver's PIN
 * has the same length (and the server keeps no two equal in a location), the PIN alone says who.
 * `one`: one approver, named for them. `pin`: two or more of one length, the pad finds them.
 * `pick`: lengths differ, the pad cannot know when a PIN is complete, so the picker stays.
 */
export function approverMode(approvers: readonly PosStaff[]): 'one' | 'pin' | 'pick' {
  if (approvers.length <= 1) return 'one';
  const [first] = approvers;
  const same = approvers.every((p) => p.pin !== null && p.pin.digits === first?.pin?.digits);
  return same ? 'pin' : 'pick';
}

export interface Authority {
  /** Active people with a PIN whose role may void (`pos.void`), in the order of the snapshot. */
  managers: readonly PosStaff[];
  /** The same for reopening a closed check (`pos.reopen`, #727). */
  reopeners: readonly PosStaff[];
  /** The same for an open price under the dish's floor (`pos.discount`, #750). */
  priceApprovers: readonly PosStaff[];
  /** The same for a cash movement by a person without `pos.cash_movement` (#1028). */
  cashApprovers: readonly PosStaff[];
  /**
   * #1837: the same for sending a kitchen dish after the kitchen closed (`pos.sold_out`: the
   * kitchen role, and owner, admin and manager).
   */
  soldOutApprovers: readonly PosStaff[];
  /** Milliseconds this person must still wait before a PIN may be tried; 0 when none. */
  waitOf(person: PosStaff): Promise<number>;
  /** `digits` is zeroed here, whatever happens. */
  ask(person: PosStaff, digits: number[]): Promise<Asked>;
  /** Milliseconds the pad that names nobody (`askAny`) must still wait; 0 when none. */
  waitOfAny(): Promise<number>;
  /** #2190: what one more wrong PIN on the sheets would make the pad wait (0: free tries left). */
  nextWaitOf(person: PosStaff): Promise<number>;
  nextWaitOfAny(): Promise<number>;
  /**
   * #1216: checks a PIN against each of `people` (those not waiting) and says whose it is. One
   * try is counted on the pad's own count (`ANY_APPROVER_COUNT`), never on each person's, so a
   * right PIN costs the others nothing and a wrong one is one try, not N. `digits` is zeroed.
   */
  askAny(people: readonly PosStaff[], digits: number[]): Promise<AskedAny>;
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
    soldOutApprovers: holding('pos.sold_out'),
    async waitOf(person) {
      const at = clock();
      return Math.max(
        waitLeft(await counter.readTries(person.id, at), at),
        waitLeft(await counter.readTries(sheetCount(person.id), at), at),
      );
    },
    async nextWaitOf(person) {
      return nextWaitMs(await counter.readTries(sheetCount(person.id), clock()));
    },
    async nextWaitOfAny() {
      return nextWaitMs(await counter.readTries(ANY_APPROVER_COUNT, clock()));
    },
    async waitOfAny() {
      const at = clock();
      return waitLeft(await counter.readTries(ANY_APPROVER_COUNT, at), at);
    },
    async askAny(people, digits) {
      try {
        // One approver whose PIN this tablet cannot check never stops the others.
        const checkable = people.filter((p) => {
          if (p.pin === null) return false;
          try {
            assertCheckable(p.pin);
            return true;
          } catch (error) {
            if (error instanceof UnsupportedVerifierError) return false;
            throw error;
          }
        });
        const at = clock();
        const free: PosStaff[] = [];
        let soonest = Number.POSITIVE_INFINITY;
        for (const p of checkable) {
          const left = Math.max(
            waitLeft(await counter.readTries(p.id, at), at),
            waitLeft(await counter.readTries(sheetCount(p.id), at), at),
          );
          if (left === 0) free.push(p);
          else soonest = Math.min(soonest, left);
        }
        // Everyone is waiting (their own wrong tries, on the lock screen too): nothing to test.
        if (free.length === 0) {
          return checkable.length === 0
            ? { kind: 'cantCheck' }
            : { kind: 'blocked', waitMs: soonest };
        }
        // TODO: #2192 a wrong PIN here charges no `sheet:` count: named sheets add guesses
        const turn = await counter.startTry(ANY_APPROVER_COUNT, at);
        if (turn.blocked) return { kind: 'blocked', waitMs: waitLeft(turn.tries, at) };
        // Every approver is checked, a right one included, so the answer takes the same time
        // whoever it is.
        let found: { person: PosStaff; keys: PinKeys } | null = null;
        for (const p of free) {
          if (p.pin === null) continue;
          const keys = await checkPin(digits, p.pin, fromBase64(verifierKeyB64));
          if (keys === null) continue;
          if (found === null) {
            found = { person: p, keys };
          } else {
            // Two people with this PIN (a stale list: the server keeps no two equal): name no one.
            keys.proofKey.fill(0);
            found.keys.proofKey.fill(0);
            return { kind: 'cantCheck' };
          }
        }
        if (found === null) {
          return {
            kind: 'wrong',
            triesLeft: triesLeft(turn.tries),
            waitMs: waitLeft(turn.tries, at),
          };
        }
        try {
          // TODO: #2192 a right PIN clears the shared count: guesses at others can be reset by it
          await counter.clearTries(ANY_APPROVER_COUNT);
        } catch (error) {
          found.keys.proofKey.fill(0);
          throw error;
        }
        return { kind: 'ok', person: found.person, keys: found.keys };
      } catch (error) {
        if (error instanceof UnsupportedVerifierError) return { kind: 'cantCheck' };
        throw error;
      } finally {
        digits.fill(0);
      }
    },
    async ask(person, digits) {
      const verifier = person.pin;
      try {
        if (verifier === null) return { kind: 'cantCheck' };
        assertCheckable(verifier); // a PIN this tablet cannot check never costs a try
        const at = clock();
        // The person's own sign-in lock holds, but their sign-in count is never charged from a
        // sheet: the try goes on the person's count for sheets, which only their own right PIN
        // clears, so nobody's right PIN resets the guesses made at another person.
        const own = waitLeft(await counter.readTries(person.id, at), at);
        if (own > 0) return { kind: 'blocked', waitMs: own };
        const turn = await counter.startTry(sheetCount(person.id), at);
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
          await counter.clearTries(sheetCount(person.id));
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
