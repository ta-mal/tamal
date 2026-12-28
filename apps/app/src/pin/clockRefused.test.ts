import { describe, expect, it } from 'vitest';
import { ApiError, type PinSession, type StaffSession } from '@tamal/api-client';
import { ClockRefused, PinAgain, StaffTokens } from './pinSession';

/**
 * #1798 (proposed, recommended default "seguir-vendiendo"): a PIN typed on a tablet whose clock
 * is a day off. The server refuses the session's first token (`401 session_expired`, "within
 * minutes of the PIN"); when the tablet's own clock explains it, the person stays in and sells,
 * and only what needs the token waits. A refusal of the PIN itself (`unauthenticated`: a proof
 * that does not check, a person given up) still asks for the PIN, whatever the clock.
 */

const HOUR = 3_600_000;
const T0 = Date.parse('2026-12-27T10:00:00Z');
const SESSION: PinSession = {
  id: 's1',
  staff_id: 'p1',
  device_id: 'd1',
  started_at: new Date(T0).toISOString(),
  proof: 'x',
};

function refusal(code: 'session_expired' | 'unauthenticated'): ApiError {
  return new ApiError({
    operation: 'startPinSession',
    code,
    status: 401,
    message: code,
    messageEs: 'Escribe tu PIN de nuevo.',
  });
}

function staff(token: string): StaffSession {
  return {
    token,
    expires_at: new Date(T0 + 600_000).toISOString(),
    permissions: [],
    session_id: 's1',
    staff_id: 'p1',
  };
}

/** The server's clock less the tablet's, as the tablet last measured it (null: not yet). */
function tokensWith(answers: (() => Promise<StaffSession>)[], gap: () => number | null) {
  let asked = 0;
  const tokens = new StaffTokens(
    () => {
      const answer = answers[Math.min(asked, answers.length - 1)];
      asked += 1;
      return answer ? answer() : Promise.reject(new Error('no answer'));
    },
    SESSION,
    () => T0,
    gap,
  );
  return { tokens, asked: () => asked };
}

describe('a first token refused while the tablet clock is a day off (#1798)', () => {
  for (const hours of [-30, 30]) {
    const way = hours > 0 ? 'ahead' : 'behind';
    it(`does not ask for the PIN again: the clock is ${String(Math.abs(hours))} h ${way}`, async () => {
      // the tablet ahead of the server: the server's clock less the tablet's is negative
      const { tokens } = tokensWith(
        [() => Promise.reject(refusal('session_expired'))],
        () => -hours * HOUR,
      );
      const error = await tokens.token().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ClockRefused);
      expect(error).not.toBeInstanceOf(PinAgain);
      expect((error as ClockRefused).offsetMs).toBe(-hours * HOUR);
    });
  }

  // The server gives a first token within 5 minutes of the PIN: a tablet past that has every PIN
  // it types refused, so typing it again never helps; well inside it, a PIN typed again does.
  // The line sits 30 s inside the window (4.5 minutes): near 5 minutes the travel of the answers
  // can make the server refuse while the gap the tablet measured still reads as under 5.
  for (const minutes of [-6, 6, -4.75, 4.75]) {
    it(`a clock ${String(minutes)} min off, past the 4.5-minute line, does not lock`, async () => {
      const { tokens } = tokensWith(
        [() => Promise.reject(refusal('session_expired'))],
        () => minutes * 60_000,
      );
      await expect(tokens.token()).rejects.toBeInstanceOf(ClockRefused);
    });
  }

  for (const minutes of [-4, 4]) {
    it(`a clock ${String(minutes)} min off, inside the line, asks for the PIN`, async () => {
      const { tokens } = tokensWith(
        [() => Promise.reject(refusal('session_expired'))],
        () => minutes * 60_000,
      );
      await expect(tokens.token()).rejects.toBeInstanceOf(PinAgain);
    });
  }

  it('a proof the server does not take still asks for the PIN, whatever the clock', async () => {
    const { tokens } = tokensWith(
      [() => Promise.reject(refusal('unauthenticated'))],
      () => -30 * HOUR,
    );
    await expect(tokens.token()).rejects.toEqual(new PinAgain('Escribe tu PIN de nuevo.'));
  });

  it('with the clock right, a refused first token asks for the PIN, as before', async () => {
    const { tokens } = tokensWith([() => Promise.reject(refusal('session_expired'))], () => 60_000);
    await expect(tokens.token()).rejects.toBeInstanceOf(PinAgain);
  });

  it('with the clock not measured yet, a refused first token asks for the PIN, as before', async () => {
    const { tokens } = tokensWith([() => Promise.reject(refusal('session_expired'))], () => null);
    await expect(tokens.token()).rejects.toBeInstanceOf(PinAgain);
  });

  it('a session that already had a token is over when refused, whatever the clock', async () => {
    let now = T0;
    let asked = 0;
    const tokens = new StaffTokens(
      () => {
        asked += 1;
        return asked === 1
          ? Promise.resolve(staff('t1'))
          : Promise.reject(refusal('session_expired'));
      },
      SESSION,
      () => now,
      () => -30 * HOUR,
    );
    expect(await tokens.token()).toBe('t1');
    now += 600_000;
    await expect(tokens.token()).rejects.toBeInstanceOf(PinAgain);
  });

  it('asks again on the next call, and takes the token once the server gives it', async () => {
    let gap = -30 * HOUR;
    const { tokens, asked } = tokensWith(
      [() => Promise.reject(refusal('session_expired')), () => Promise.resolve(staff('t2'))],
      () => gap,
    );
    await expect(tokens.token()).rejects.toBeInstanceOf(ClockRefused);
    gap = 0;
    expect(await tokens.token()).toBe('t2');
    expect(asked()).toBe(2);
  });

  it('once the clock is right, a session stamped on the wrong one asks for the PIN', async () => {
    let gap = 30 * HOUR;
    const { tokens } = tokensWith([() => Promise.reject(refusal('session_expired'))], () => gap);
    await expect(tokens.token()).rejects.toBeInstanceOf(ClockRefused);
    gap = 0;
    await expect(tokens.token()).rejects.toBeInstanceOf(PinAgain);
  });
});
