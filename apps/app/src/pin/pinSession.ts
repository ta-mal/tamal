import { isApiError, type PinSession, type StaffSession } from '@tamal/api-client';
import { uuid7 } from '../lib/bytes';
import { onServerClock, serverClockKnown, stampNow } from '../local/serverClock';
import { CLOCK_RIGHT_MS } from './clockNote';
import { proveSession, type PinKeys } from './pinCrypto';

/**
 * A PIN session (contract 5.7): "this person typed their PIN on this tablet at this instant",
 * with a proof only their PIN on this tablet could make. Written every time a PIN is accepted,
 * also with no network; the proof key is forgotten right after.
 */
export const PIN_SESSION_MAX_MS = 12 * 60 * 60 * 1000;

export async function newPinSession(
  keys: PinKeys,
  staffId: string,
  deviceId: string,
  nowMs: number,
): Promise<PinSession> {
  const at = Math.floor(nowMs);
  const id = uuid7(at);
  let proof: string;
  try {
    proof = await proveSession(keys, id, staffId, deviceId, at);
  } finally {
    keys.proofKey.fill(0);
  }
  return {
    id,
    staff_id: staffId,
    device_id: deviceId,
    started_at: new Date(at).toISOString(),
    proof,
  };
}

export function sessionOver(session: PinSession, nowMs: number): boolean {
  return nowMs - Date.parse(session.started_at) >= PIN_SESSION_MAX_MS;
}

/** The server will not give this session a token: the person types their PIN again. */
export class PinAgain extends Error {
  override name = 'PinAgain';
  constructor(readonly messageEs: string) {
    super('The PIN session has no token any more.');
  }
}

/**
 * #1798 (proposed, recommended default "seguir-vendiendo"): the server would not give this
 * session its first token (`401 session_expired`) and the tablet's clock explains why: it is more
 * than `CLOCK_RIGHT_MS` (the server's 5-minute first-token window less 30 s) off the server's, so
 * the session was stamped on a wrong clock. The person stays in and sells (the POS needs no
 * token); what needs the token waits. `offsetMs` is the server's clock less the tablet's: negative when the tablet runs ahead.
 */
export class ClockRefused extends Error {
  override name = 'ClockRefused';
  constructor(readonly offsetMs: number) {
    super("The PIN session's first token was refused: the tablet's clock is off.");
  }
}

/** The server's clock less the tablet's, once an answer measured it; null before. */
export function measuredClockGap(): number | null {
  return serverClockKnown() ? onServerClock(0) : null;
}

/** The PIN session's back-office token, asked for again whenever it runs out. */
export class StaffTokens {
  private current: StaffSession | null = null;
  private asking: Promise<StaffSession> | null = null;
  /** The server gave this session a token once: a refusal now means the session is over. */
  private hadToken = false;

  constructor(
    private readonly start: (session: PinSession) => Promise<StaffSession>,
    readonly session: PinSession,
    // TM-2153: the session's instants are stamped (the server's clock as known at the PIN).
    private readonly now: () => number = stampNow,
    private readonly clockGap: () => number | null = measuredClockGap,
  ) {}

  /**
   * The token, asking the server when there is none or it is about to run out.
   * Throws `PinAgain` when the server says the session is over (`401 session_expired` or
   * `unauthenticated`); `ClockRefused` when the first token is refused as too far from the PIN
   * and the tablet's measured clock explains it (#1798); any other error (no network,
   * `device_revoked`) as it came. A proof the server does not take (`unauthenticated`), a
   * session that had a token, or a clock not measured yet: always `PinAgain`, as before.
   */
  async token(): Promise<string> {
    if (sessionOver(this.session, this.now())) throw new PinAgain('Escribe tu PIN de nuevo.');
    const c = this.current;
    if (c !== null && Date.parse(c.expires_at) - this.now() > 15_000) return c.token;
    this.asking ??= this.start(this.session).finally(() => {
      this.asking = null;
    });
    try {
      this.current = await this.asking;
      this.hadToken = true;
      return this.current.token;
    } catch (error) {
      if (
        isApiError(error) &&
        (error.code === 'session_expired' || error.code === 'unauthenticated')
      ) {
        this.current = null;
        if (error.code === 'session_expired' && !this.hadToken) {
          const gap = this.clockGap();
          if (gap !== null && Math.abs(gap) > CLOCK_RIGHT_MS) throw new ClockRefused(gap);
        }
        throw new PinAgain(error.messageEs);
      }
      throw error;
    }
  }

  /** A back-office call said `401 session_expired`: the next call asks for a new token. */
  forget(): void {
    this.current = null;
  }
}
