import type { FullConfig, Reporter, TestCase, TestResult } from '@playwright/test/reporter';

/**
 * Archives the dishes a test made as soon as that test is over (#1172).
 *
 * The mock is shared by every test of a run and never resets, and almost every test adds dishes
 * of its own to the first category. By the end of a run that category held hundreds of buttons,
 * and every screen read, re-render and Playwright's own page snapshot (taken at each failed poll
 * of an `expect`) grew with it: on a CI runner a copy that takes 25 ms on a fresh mock took
 * seconds, and the 5 s waits after "Reimprimir comanda", "Listo" and the like lost (Firefox).
 *
 * A reporter runs in the runner's process and sees which tests are running, so it can tell whose
 * dish is whose without any spec changing: a dish belongs to the tests running when it first
 * showed up in the menu, and is archived when the last of them has ended. An archived dish
 * leaves every tablet's menu at its next pull. The dishes the mock starts with are never touched.
 * Orders a test lets reach the mock are cancelled the same way (`sweepOrders`).
 * Nothing here runs against an app that was already running (`TAMAL_E2E_BASE_URL`) unless
 * `TAMAL_E2E_JANITOR=1` says its mock is the run's own.
 */
const OWNER = { Authorization: 'Bearer mock-owner' };
const SWEEP_EVERY_MS = 2_000;

interface Page {
  items: { id: string }[];
  next_cursor: string | null;
}

export default class MenuReporter implements Reporter {
  private base: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private sweeping = false;
  private baseline: Set<string> | null = null;
  private readonly running = new Set<string>();
  /** The tests that were running when a dish first showed up: it goes when all of them ended. */
  private readonly owners = new Map<string, Set<string>>();
  private baselineOrders: Set<string> | null = null;
  private readonly orderOwners = new Map<string, Set<string>>();

  printsToStdio(): boolean {
    return false;
  }

  onBegin(config: FullConfig): void {
    const base = config.projects[0]?.use.baseURL;
    // An app that was already running is left alone, unless the run says it is a mock of its own
    // (`TAMAL_E2E_JANITOR=1`: one mock for several runs in a row, to watch what piles up).
    const own = process.env.TAMAL_E2E_BASE_URL === undefined;
    if (!own && process.env.TAMAL_E2E_JANITOR !== '1') {
      // Without the janitor the first category fills with the dishes of every test, and by the
      // third shard its button says "Tacos 3074": the category buttons wrap to a third row, the
      // order screens lose a row of dishes, and layout specs (r6, r7, order-*) fail at random.
      process.stderr.write(
        'menu janitor OFF: this mock keeps every dish and order the tests make, so layout specs ' +
          "fail at random. If the mock is this run's own, set TAMAL_E2E_JANITOR=1.\n",
      );
      return;
    }
    if (base === undefined) return;
    this.base = base;
    void this.sweep().then(() => {
      this.timer = setInterval(() => void this.sweep(), SWEEP_EVERY_MS);
    });
  }

  onTestBegin(test: TestCase, result: TestResult): void {
    this.running.add(key(test, result));
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    this.running.delete(key(test, result));
  }

  onEnd(): void {
    if (this.timer !== null) clearInterval(this.timer);
  }

  private async listIds(base: string, path: string): Promise<string[]> {
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const query = new URLSearchParams({ limit: '200' });
      if (cursor !== null) query.set('cursor', cursor);
      const joiner = path.includes('?') ? '&' : '?';
      const answer = await fetch(`${base}${path}${joiner}${query.toString()}`, { headers: OWNER });
      if (!answer.ok) throw new Error(`Listing ${path} answered ${String(answer.status)}.`);
      const page = (await answer.json()) as Page;
      ids.push(...page.items.map((item) => item.id));
      cursor = page.next_cursor;
    } while (cursor !== null);
    return ids;
  }

  /**
   * The orders a test lets reach the mock stay open there, and each one is listed under "Sin
   * mesa" by every tablet whose floor lacks its table (a takeout, or a sale on a table of the
   * test's own): by the end of a run the list held hundreds and the specs that read it failed.
   * An order belongs to the tests running when it first showed up and is cancelled, by the mock's
   * test-only route, when the last of them has ended. The orders the mock starts with stay.
   */
  private async sweepOrders(base: string): Promise<void> {
    const ids = await this.listIds(base, '/v1/orders?status=open');
    this.baselineOrders ??= new Set(ids);
    for (const id of ids) {
      if (!this.baselineOrders.has(id) && !this.orderOwners.has(id)) {
        this.orderOwners.set(id, new Set(this.running));
      }
    }
    for (const [id, owners] of this.orderOwners) {
      if ([...owners].some((owner) => this.running.has(owner))) continue;
      await fetch(`${base}/mock/orders/${id}/discard`, { method: 'POST' });
      this.orderOwners.delete(id);
    }
  }

  private async sweep(): Promise<void> {
    const base = this.base;
    if (base === null || this.sweeping) return;
    this.sweeping = true;
    try {
      // A failed order sweep never keeps the dishes from being swept.
      await this.sweepOrders(base).catch(() => undefined);
      const ids = await this.listIds(base, '/v1/menu/items');
      // The first sweep, before any test has run, fixes which dishes the mock started with.
      this.baseline ??= new Set(ids);
      if (process.env.TAMAL_E2E_JANITOR_LOG !== undefined) {
        process.stdout.write(`menu janitor: ${String(ids.length)} active dishes\n`);
      }
      for (const id of ids) {
        if (!this.baseline.has(id) && !this.owners.has(id)) {
          this.owners.set(id, new Set(this.running));
        }
      }
      for (const [id, owners] of this.owners) {
        if ([...owners].some((owner) => this.running.has(owner))) continue;
        await fetch(`${base}/v1/menu/items/${id}`, { method: 'DELETE', headers: OWNER });
        this.owners.delete(id);
      }
    } catch {
      // The next sweep tries again; a janitor that fails never fails a run.
    } finally {
      this.sweeping = false;
    }
  }
}

const key = (test: TestCase, result: TestResult): string => `${test.id}#${String(result.retry)}`;
