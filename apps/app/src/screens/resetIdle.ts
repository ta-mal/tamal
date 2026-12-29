/**
 * #1990: when the manager's session on the tablet ends for lack of a touch. Measured on the clock,
 * never by one long timer: a tablet that sleeps freezes its timers, so the screen checks every few
 * seconds and again when it is shown, and a sleep past the limit ends the session at the first
 * check after waking. It ends once; a later touch does not bring it back.
 */
export class IdleWatch {
  private last: number;
  private over = false;

  constructor(
    private readonly limitMs: number,
    private readonly now: () => number,
    private readonly onIdle: () => void,
  ) {
    this.last = now();
  }

  touch(): void {
    if (!this.over) this.last = this.now();
  }

  check(): void {
    if (this.over || this.now() - this.last < this.limitMs) return;
    this.over = true;
    this.onIdle();
  }
}

/** How often the screen checks (and so how late, at most, the session ends past the limit). */
export const IDLE_CHECK_MS = 5_000;
