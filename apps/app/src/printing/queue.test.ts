import { encodeTicket, resolveProfile, text, type Ticket } from '@tamal/escpos';
import { afterEach, describe, expect, it } from 'vitest';
import { PrinterError, type PrinterTransport } from '../platform';
import { EMPTY_CONFIG, type PrinterConfig, type PrintingConfig } from './config';
import type { DriverTimings } from './driver';
import {
  createPrefsQueueStore,
  createPrintQueue,
  type PrintJob,
  type PrintQueue,
  type PrintQueueStore,
  type QueueOptions,
} from './queue';
import { FakePrinter, type FakePrinterOptions } from './testing/fakePrinter.testing';
import { nodeTransport } from './testing/nodeTransport.testing';

/**
 * The queue against printers that listen on real ports and misbehave on purpose. Each case
 * is one way a ticket goes wrong in a restaurant, and asserts three things: what state the
 * job ends in, what a person can do about it, and how many times the ticket reached paper.
 */

const FAST: DriverTimings = {
  connectMs: 1000,
  statusMs: 150,
  writeMs: 1000,
  confirmBaseMs: 300,
  confirmPerLineMs: 0,
  readSliceMs: 40,
  lingerMs: 60,
};

const STATION = 'station-kitchen';

function ticket(name: string): Ticket {
  return {
    kind: 'kitchen',
    title: `Comanda ${name}`,
    blocks: [text(`2 x ${name}`), text('** SIN CEBOLLA **')],
    copyLabel: 'REIMPRESIÓN',
  };
}

const printers: FakePrinter[] = [];
afterEach(async () => {
  await Promise.all(printers.splice(0).map((fake) => fake.stop()));
});

async function fakePrinter(options: FakePrinterOptions = {}): Promise<FakePrinter> {
  const fake = new FakePrinter(options);
  await fake.start();
  printers.push(fake);
  return fake;
}

function configOf(fake: FakePrinter, id: string, paper: 80 | 58 = 80): PrinterConfig {
  return { id, name: id, target: fake.target, settings: { model: 'epson', paper } };
}

function memoryStore(initial: PrintJob[] = []): PrintQueueStore & { saved: PrintJob[] } {
  const store = {
    saved: initial,
    load: () => store.saved,
    save(jobs: readonly PrintJob[]) {
      // Through JSON, as real storage would: what cannot be saved is found out here.
      store.saved = JSON.parse(JSON.stringify(jobs)) as PrintJob[];
    },
  };
  return store;
}

interface Bench {
  queue: PrintQueue;
  store: ReturnType<typeof memoryStore>;
  config: { current: PrintingConfig };
}

function bench(
  printerConfigs: PrinterConfig[],
  overrides: Partial<QueueOptions> = {},
  jobs: PrintJob[] = [],
): Bench {
  const [first] = printerConfigs;
  const config = {
    current: {
      ...EMPTY_CONFIG,
      printers: printerConfigs,
      stations: first ? { [STATION]: first.id } : {},
      receipts: first?.id ?? null,
    } satisfies PrintingConfig,
  };
  const store = memoryStore(jobs);
  const queue = createPrintQueue({
    transport: nodeTransport,
    getConfig: () => config.current,
    store,
    timings: FAST,
    retryDelayMs: 30,
    breakerMs: 150,
    ...overrides,
  });
  return { queue, store, config };
}

const toKitchen = (name: string) => ({
  ticket: ticket(name),
  route: { to: 'station', stationId: STATION } as const,
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const paperOf = (fake: FakePrinter) => fake.paper;
const state = (queue: PrintQueue, job: PrintJob) => queue.getState().find((j) => j.id === job.id);

describe('a ticket that prints', () => {
  it('ends as printed, once, and is saved as such', async () => {
    const fake = await fakePrinter();
    const { queue, store } = bench([configOf(fake, 'cocina')]);

    const job = queue.enqueue(toKitchen('Taco al pastor'));
    expect(job.state).toBe('queued');
    const settled = await queue.whenSettled(job.id);

    expect(settled).toMatchObject({
      state: 'printed',
      cause: null,
      attempts: 1,
      printerName: 'cocina',
    });
    expect(fake.jobs).toHaveLength(1);
    expect(paperOf(fake)).toContain('2 x Taco al pastor');
    expect(store.saved.map((saved) => saved.state)).toEqual(['printed']);
  });

  it('prints the tickets of one printer in the order they were asked for', async () => {
    const fake = await fakePrinter({ printMs: 30 });
    const { queue } = bench([configOf(fake, 'cocina')]);

    const jobs = ['Uno', 'Dos', 'Tres'].map((name) => queue.enqueue(toKitchen(name)));
    await Promise.all(jobs.map((job) => queue.whenSettled(job.id)));

    expect(fake.jobs).toHaveLength(3);
    expect(paperOf(fake).indexOf('Uno')).toBeLessThan(paperOf(fake).indexOf('Dos'));
    expect(paperOf(fake).indexOf('Dos')).toBeLessThan(paperOf(fake).indexOf('Tres'));
    // One conversation at a time: a printer takes one connection.
    expect(fake.connections).toBe(3);
  });

  it('does not make the bar wait for the kitchen', async () => {
    const kitchen = await fakePrinter({ printMs: 250 });
    const bar = await fakePrinter();
    const { queue } = bench([configOf(kitchen, 'cocina'), configOf(bar, 'barra')]);

    const slow = queue.enqueue(toKitchen('Mole'));
    const quick = queue.enqueue({
      ticket: ticket('Cerveza'),
      route: { to: 'printer', printerId: 'barra' },
    });
    await queue.whenSettled(quick.id);

    expect(state(queue, slow)?.state).toBe('printing');
    await queue.whenSettled(slow.id);
  });

  it('prints one ticket for two requests with the same key', async () => {
    const fake = await fakePrinter();
    const { queue } = bench([configOf(fake, 'cocina')]);

    const first = queue.enqueue({ ...toKitchen('Gringa'), dedupeKey: 'order-1:send-1:kitchen' });
    const second = queue.enqueue({ ...toKitchen('Gringa'), dedupeKey: 'order-1:send-1:kitchen' });
    expect(second.id).toBe(first.id);
    await queue.whenSettled(first.id);
    await sleep(50);

    expect(queue.getState()).toHaveLength(1);
    expect(fake.jobs).toHaveLength(1);
  });

  it("gives back the caller's own references with the job", async () => {
    const fake = await fakePrinter();
    const { queue } = bench([configOf(fake, 'cocina')]);
    const heard: PrintJob[] = [];
    queue.onSettled((job) => heard.push(job));

    const job = queue.enqueue({
      ...toKitchen('Gringa'),
      source: { orderId: 'o1', lineIds: 'l1,l2' },
    });
    await queue.whenSettled(job.id);

    expect(heard).toHaveLength(1);
    expect(heard[0]).toMatchObject({
      state: 'printed',
      source: { orderId: 'o1', lineIds: 'l1,l2' },
    });
  });
});

describe('the printer is off', () => {
  it('tries once more by itself, then fails loudly with nothing printed', async () => {
    const fake = await fakePrinter();
    await fake.stop();
    const { queue } = bench([configOf(fake, 'cocina')]);
    const seen = new Set<string>();
    queue.subscribe(() => {
      for (const job of queue.getState()) seen.add(job.state);
    });

    const settled = await queue.whenSettled(queue.enqueue(toKitchen('Taco')).id);

    expect(settled).toMatchObject({ state: 'failed', cause: 'refused', attempts: 2 });
    expect([...seen]).toEqual(expect.arrayContaining(['printing', 'retrying', 'failed']));
    expect(fake.jobs).toEqual([]);
  });

  it('prints once when a person retries after switching it on', async () => {
    const fake = await fakePrinter();
    await fake.stop();
    const { queue } = bench([configOf(fake, 'cocina')]);
    const job = queue.enqueue(toKitchen('Taco'));
    await queue.whenSettled(job.id);

    await fake.start();
    queue.retry(job.id);
    const settled = await queue.whenSettled(job.id);

    expect(settled).toMatchObject({ state: 'printed', cause: null });
    expect(fake.jobs).toHaveLength(1);
    // Nothing of it had been printed: it is the ticket, not a copy.
    expect(paperOf(fake)).not.toContain('REIMPRESI');
  });

  it('fails the tickets behind it at once instead of one timeout each', async () => {
    const fake = await fakePrinter();
    await fake.stop();
    const { queue } = bench([configOf(fake, 'cocina')]);

    const jobs = ['Uno', 'Dos', 'Tres'].map((name) => queue.enqueue(toKitchen(name)));
    const settled = await Promise.all(jobs.map((job) => queue.whenSettled(job.id)));

    expect(settled.map((job) => job.state)).toEqual(['failed', 'failed', 'failed']);
    expect(settled.map((job) => job.attempts)).toEqual([2, 0, 0]);
    expect(settled.map((job) => job.cause)).toEqual(['refused', 'refused', 'refused']);
  });

  it('tries for real again once the pause is over', async () => {
    const fake = await fakePrinter();
    await fake.stop();
    const { queue } = bench([configOf(fake, 'cocina')]);
    await queue.whenSettled(queue.enqueue(toKitchen('Uno')).id);

    await fake.start();
    await sleep(200);
    const later = await queue.whenSettled(queue.enqueue(toKitchen('Dos')).id);

    expect(later.state).toBe('printed');
  });
});

describe('the address is wrong, or the tablet is off the Wi-Fi', () => {
  const unreachable = (code: 'timeout' | 'unreachable'): PrinterTransport => ({
    ...nodeTransport,
    connect: (target, timeoutMs) =>
      target.host === '10.0.0.99'
        ? Promise.reject(new PrinterError(code, 'no way there'))
        : nodeTransport.connect(target, timeoutMs),
  });
  const lost: PrinterConfig = {
    id: 'cocina',
    name: 'Cocina',
    target: { transport: 'tcp', host: '10.0.0.99', port: 9100 },
    settings: { model: 'epson', paper: 80 },
  };

  it.each(['timeout', 'unreachable'] as const)('fails with the reason: %s', async (code) => {
    const { queue } = bench([lost], { transport: unreachable(code) });
    const settled = await queue.whenSettled(queue.enqueue(toKitchen('Taco')).id);
    expect(settled).toMatchObject({ state: 'failed', cause: code, attempts: 2 });
  });

  it('prints on another printer when a person reroutes it, laid out for that printer', async () => {
    const bar = await fakePrinter();
    const small = configOf(bar, 'barra', 58);
    const { queue } = bench([lost, small], { transport: unreachable('unreachable') });
    const job = queue.enqueue(toKitchen('Quesadilla de champiñones con epazote y queso Oaxaca'));
    await queue.whenSettled(job.id);

    queue.retry(job.id, 'barra');
    const settled = await queue.whenSettled(job.id);

    expect(settled).toMatchObject({ state: 'printed', printerId: 'barra', printerName: 'barra' });
    // The same ticket, wrapped again for 58 mm paper, and not marked as a copy.
    expect(bar.jobs).toEqual([encodeTicket(job.ticket, resolveProfile(small.settings))]);
  });
});

describe('the printer says it cannot print', () => {
  it.each([
    ['paperOut', 'paper_out'],
    ['coverOpen', 'cover_open'],
  ] as const)(
    'fails at the first try when %s, and prints once it is fixed',
    async (flag, cause) => {
      const fake = await fakePrinter();
      fake.state[flag] = true;
      const { queue } = bench([configOf(fake, 'cocina')]);
      const job = queue.enqueue(toKitchen('Taco'));

      // Trying again by itself cannot help: a person has to go to the printer.
      expect(await queue.whenSettled(job.id)).toMatchObject({
        state: 'failed',
        cause,
        attempts: 1,
      });
      expect(fake.jobs).toEqual([]);
      expect(queue.getHealth().cocina).toMatchObject({ state: 'problem', cause });

      fake.recover();
      queue.retry(job.id);
      expect((await queue.whenSettled(job.id)).state).toBe('printed');
      expect(fake.jobs).toHaveLength(1);
      expect(queue.getHealth().cocina).toMatchObject({ state: 'ready', cause: null });
    },
  );
});

describe('something goes wrong in the middle of a ticket', () => {
  it('never sends it again by itself when the paper ends', async () => {
    const fake = await fakePrinter();
    fake.failNextJob('paperOut', 15);
    const { queue } = bench([configOf(fake, 'cocina')]);

    const job = queue.enqueue(toKitchen('Taco'));
    const settled = await queue.whenSettled(job.id);
    await sleep(150);

    expect(settled).toMatchObject({ state: 'uncertain', cause: 'paper_out', attempts: 1 });
    expect(fake.jobs).toHaveLength(1);
    expect(fake.connections).toBe(1);
  });

  it('prints a copy, marked as one, when a person asks for it', async () => {
    const fake = await fakePrinter();
    fake.failNextJob('paperOut', 15);
    const { queue } = bench([configOf(fake, 'cocina')]);
    const job = queue.enqueue({ ...toKitchen('Taco'), source: { orderId: 'o1' } });
    await queue.whenSettled(job.id);

    fake.recover();
    const copy = queue.reprint(job.id);
    if (copy === null) throw new Error('no copy');
    const settled = await queue.whenSettled(copy.id);

    expect(settled).toMatchObject({ state: 'printed', copyOf: job.id, source: { orderId: 'o1' } });
    // The half ticket, then the whole one with the mark at the top and at the bottom.
    expect(fake.jobs).toHaveLength(2);
    expect(
      Buffer.from(fake.jobs[1] ?? [])
        .toString('latin1')
        .match(/REIMPRESI/g),
    ).toHaveLength(2);
    // The copy took the place of the job nobody was sure about.
    expect(state(queue, job)?.state).toBe('cancelled');
  });

  it('is uncertain when the printer stops answering, until a person says it came out', async () => {
    const fake = await fakePrinter();
    fake.failNextJob('stall', 25);
    const { queue } = bench([configOf(fake, 'cocina')]);
    const heard: string[] = [];
    queue.onSettled((job) => heard.push(job.state));

    const job = queue.enqueue(toKitchen('Taco'));
    expect(await queue.whenSettled(job.id)).toMatchObject({
      state: 'uncertain',
      cause: 'no_confirmation',
    });

    queue.confirm(job.id);
    expect(state(queue, job)).toMatchObject({ state: 'printed', cause: null });
    expect(heard).toEqual(['uncertain', 'printed']);
    expect(fake.connections).toBe(1);
  });

  it('is uncertain when the printer hangs up', async () => {
    const fake = await fakePrinter();
    fake.failNextJob('hangUp', 12);
    const { queue } = bench([configOf(fake, 'cocina')]);

    const settled = await queue.whenSettled(queue.enqueue(toKitchen('Taco')).id);
    await sleep(100);

    expect(settled).toMatchObject({ state: 'uncertain', cause: 'closed', attempts: 1 });
    expect(fake.connections).toBe(1);
  });

  it('wakes up uncertain, and prints nothing, when the app died while printing', async () => {
    const fake = await fakePrinter();
    const first = bench([configOf(fake, 'cocina')]);
    const job = first.queue.enqueue(toKitchen('Taco'));
    // The app is killed here: what is in storage is all that is left.
    const atDeath = first.store.saved.map((saved) => ({ ...saved, state: 'printing' as const }));
    await first.queue.whenSettled(job.id);
    const printedBefore = fake.jobs.length;

    const second = bench([configOf(fake, 'cocina')], {}, atDeath);
    second.queue.start();
    await sleep(150);

    expect(second.queue.getState()).toMatchObject([
      { id: job.id, state: 'uncertain', cause: 'interrupted' },
    ]);
    expect(fake.jobs).toHaveLength(printedBefore);
  });
});

describe('a printer that never answers', () => {
  it('ends as sent, and is not asked the second time', async () => {
    const fake = await fakePrinter({ answersStatus: false, confirms: false });
    const { queue } = bench([configOf(fake, 'cocina')]);

    const first = await queue.whenSettled(queue.enqueue(toKitchen('Uno')).id);
    expect(first.state).toBe('sent');
    expect(queue.getHealth().cocina).toMatchObject({ state: 'ready', reports: false });

    const started = Date.now();
    const second = await queue.whenSettled(queue.enqueue(toKitchen('Dos')).id);
    expect(second.state).toBe('sent');
    expect(Date.now() - started).toBeLessThan(FAST.statusMs + FAST.lingerMs);
    expect(fake.jobs).toHaveLength(2);
  });
});

describe('a printer that says how it is but never confirms a job', () => {
  it('is waited for once, then its tickets are "sent" without the wait', async () => {
    const fake = await fakePrinter({ confirms: false });
    const { queue } = bench([configOf(fake, 'cocina')]);

    const first = await queue.whenSettled(queue.enqueue(toKitchen('Uno')).id);
    expect(first.state).toBe('sent');

    const started = Date.now();
    const second = await queue.whenSettled(queue.enqueue(toKitchen('Dos')).id);
    expect(second.state).toBe('sent');
    expect(Date.now() - started).toBeLessThan(FAST.confirmBaseMs);
    expect(queue.getHealth().cocina).toMatchObject({ state: 'ready', reports: true });
    expect(fake.jobs).toHaveLength(2);

    // It still says when it has no paper, and that still stops a ticket.
    fake.state.paperOut = true;
    const third = await queue.whenSettled(queue.enqueue(toKitchen('Tres')).id);
    expect(third).toMatchObject({ state: 'failed', cause: 'paper_out' });
    expect(fake.jobs).toHaveLength(2);
  });
});

describe('a ticket with nowhere to go', () => {
  it('fails, visibly, when no printer is assigned on this device', async () => {
    const fake = await fakePrinter();
    const { queue, config } = bench([configOf(fake, 'cocina')]);
    config.current = { ...config.current, stations: {} };

    const job = queue.enqueue(toKitchen('Taco'));
    expect(job).toMatchObject({ state: 'failed', cause: 'no_printer', printerId: null });

    // A person picks a printer for it.
    queue.retry(job.id, 'cocina');
    expect((await queue.whenSettled(job.id)).state).toBe('printed');
  });

  it('fails when its printer was removed while it waited', async () => {
    const fake = await fakePrinter({ printMs: 80 });
    const { queue, config } = bench([configOf(fake, 'cocina')]);
    const first = queue.enqueue(toKitchen('Uno'));
    const second = queue.enqueue(toKitchen('Dos'));
    config.current = { ...config.current, printers: [], stations: {} };

    await queue.whenSettled(first.id);
    expect(await queue.whenSettled(second.id)).toMatchObject({
      state: 'failed',
      cause: 'no_printer',
    });
  });

  it('says a browser cannot print, without pretending to try', async () => {
    const browser: PrinterTransport = {
      isAvailable: false,
      kinds: [],
      send: () => Promise.reject(new PrinterError('unavailable', 'no sockets')),
      connect: () => Promise.reject(new PrinterError('unavailable', 'no sockets')),
    };
    const fake = await fakePrinter();
    const { queue } = bench([configOf(fake, 'cocina')], { transport: browser });

    const job = queue.enqueue(toKitchen('Taco'));
    expect(job).toMatchObject({ state: 'failed', cause: 'unavailable', attempts: 0 });
    expect(await queue.check('cocina')).toMatchObject({
      state: 'unreachable',
      cause: 'unavailable',
    });
  });
});

describe('what a person can do with a job', () => {
  it('cancels a ticket that is still waiting, and it never prints', async () => {
    const fake = await fakePrinter({ printMs: 100 });
    const { queue } = bench([configOf(fake, 'cocina')]);
    const first = queue.enqueue(toKitchen('Uno'));
    const second = queue.enqueue(toKitchen('Dos'));

    queue.cancel(second.id);
    await queue.whenSettled(first.id);
    await sleep(80);

    expect(state(queue, second)?.state).toBe('cancelled');
    expect(fake.jobs).toHaveLength(1);
  });

  it('cannot take back a ticket that is printing', async () => {
    const fake = await fakePrinter({ printMs: 100 });
    const { queue } = bench([configOf(fake, 'cocina')]);
    const job = queue.enqueue(toKitchen('Uno'));
    await sleep(40);

    queue.cancel(job.id);
    expect((await queue.whenSettled(job.id)).state).toBe('printed');
  });

  it('stops trying when a ticket is cancelled between two tries', async () => {
    const fake = await fakePrinter();
    await fake.stop();
    const { queue } = bench([configOf(fake, 'cocina')], { retryDelayMs: 200 });
    const job = queue.enqueue(toKitchen('Uno'));
    await sleep(80);
    expect(state(queue, job)?.state).toBe('retrying');

    queue.cancel(job.id);
    await fake.start();
    await sleep(300);

    expect(state(queue, job)).toMatchObject({ state: 'cancelled', attempts: 1 });
    expect(fake.jobs).toEqual([]);
  });

  it('reprints a printed ticket as a copy and leaves the original as it was', async () => {
    const fake = await fakePrinter();
    const { queue } = bench([configOf(fake, 'cocina')]);
    const job = queue.enqueue(toKitchen('Uno'));
    await queue.whenSettled(job.id);

    const copy = queue.reprint(job.id);
    await queue.whenSettled(copy?.id ?? '');

    expect(state(queue, job)?.state).toBe('printed');
    expect(Buffer.from(fake.jobs[0] ?? []).toString('latin1')).not.toContain('REIMPRESI');
    expect(Buffer.from(fake.jobs[1] ?? []).toString('latin1')).toContain('REIMPRESI');
  });

  it('only retries what failed and only confirms what is uncertain', async () => {
    const fake = await fakePrinter();
    const { queue } = bench([configOf(fake, 'cocina')]);
    const job = queue.enqueue(toKitchen('Uno'));
    await queue.whenSettled(job.id);

    queue.retry(job.id);
    queue.confirm(job.id);
    queue.cancel(job.id);
    await sleep(60);

    expect(state(queue, job)?.state).toBe('printed');
    expect(fake.jobs).toHaveLength(1);
  });
});

describe('after the app is closed and opened again', () => {
  const waiting = (ageMs: number): PrintJob => ({
    id: 'job-1',
    ticket: ticket('Taco'),
    route: { to: 'station', stationId: STATION },
    printerId: 'cocina',
    printerName: 'cocina',
    state: 'queued',
    cause: null,
    attempts: 0,
    paperLow: false,
    createdAt: new Date(Date.now() - ageMs).toISOString(),
    updatedAt: new Date(Date.now() - ageMs).toISOString(),
    dedupeKey: null,
    source: null,
    copyOf: null,
  });

  it('prints a ticket that was waiting a moment ago', async () => {
    const fake = await fakePrinter();
    const { queue } = bench([configOf(fake, 'cocina')], {}, [waiting(5_000)]);
    queue.start();
    expect((await queue.whenSettled('job-1')).state).toBe('printed');
    expect(fake.jobs).toHaveLength(1);
  });

  it('does not print by itself a ticket from long ago: a person decides', async () => {
    const fake = await fakePrinter();
    const { queue } = bench([configOf(fake, 'cocina')], {}, [waiting(3 * 60 * 60_000)]);
    queue.start();
    await sleep(100);

    expect(queue.getState()).toMatchObject([{ state: 'failed', cause: 'stale' }]);
    expect(fake.jobs).toEqual([]);

    queue.retry('job-1');
    expect((await queue.whenSettled('job-1')).state).toBe('printed');
  });

  it('closes a failure nobody dealt with since yesterday, and keeps one from this morning', () => {
    const hours = (n: number) => n * 60 * 60_000;
    const failed = (id: string, ageMs: number): PrintJob => ({
      ...waiting(ageMs),
      id,
      state: 'failed',
      cause: 'timeout',
    });
    const { queue } = bench([], {}, [failed('old', hours(30)), failed('recent', hours(3))]);
    queue.start();
    expect(queue.getState().map((job) => [job.id, job.state])).toEqual([
      ['old', 'cancelled'],
      ['recent', 'failed'],
    ]);
  });

  it('keeps every job that needs a person and only the newest finished ones', async () => {
    const fake = await fakePrinter();
    const { queue, store } = bench([configOf(fake, 'cocina')], { keepFinished: 2 });
    fake.failNextJob('hangUp', 5);
    const lost = queue.enqueue(toKitchen('Perdido'));
    await queue.whenSettled(lost.id);
    for (const name of ['Uno', 'Dos', 'Tres']) {
      await queue.whenSettled(queue.enqueue(toKitchen(name)).id);
    }

    expect(store.saved.map((job) => job.ticket.title)).toEqual([
      'Comanda Perdido',
      'Comanda Dos',
      'Comanda Tres',
    ]);
  });

  it('reads nothing from storage that is not a list of jobs', () => {
    const values = new Map<string, string>([['printQueue', '{"not":"a list"}']]);
    const prefs = {
      get: (key: string) => values.get(key) ?? null,
      set: (key: string, value: string) => void values.set(key, value),
      remove: (key: string) => void values.delete(key),
    };
    expect(createPrefsQueueStore(prefs).load()).toEqual([]);
    values.set('printQueue', 'not json');
    expect(createPrefsQueueStore(prefs).load()).toEqual([]);
    values.set('printQueue', JSON.stringify([{ id: 'x' }, waiting(0)]));
    expect(createPrefsQueueStore(prefs).load()).toHaveLength(1);
  });
});

describe('looking at a printer', () => {
  it('reports ready, a named problem, or no answer', async () => {
    const fake = await fakePrinter();
    const { queue } = bench([configOf(fake, 'cocina')]);

    expect(await queue.check('cocina')).toMatchObject({
      state: 'ready',
      reports: true,
      cause: null,
    });
    fake.state.paperLow = true;
    expect(await queue.check('cocina')).toMatchObject({ state: 'ready', paperLow: true });
    fake.state.paperOut = true;
    expect(await queue.check('cocina')).toMatchObject({ state: 'problem', cause: 'paper_out' });
    await fake.stop();
    expect(await queue.check('cocina')).toMatchObject({ state: 'unreachable', cause: 'refused' });
    expect(fake.jobs).toEqual([]);
  });

  it('waits its turn behind a ticket instead of opening a second connection', async () => {
    const fake = await fakePrinter({ printMs: 80 });
    const { queue } = bench([configOf(fake, 'cocina')]);
    const job = queue.enqueue(toKitchen('Uno'));
    const check = queue.check('cocina');

    expect(queue.getHealth().cocina?.state).toBe('checking');
    expect((await check).state).toBe('ready');
    expect(state(queue, job)?.state).toBe('printed');
  });

  it('lets tickets through again as soon as a look finds the printer back', async () => {
    const fake = await fakePrinter();
    await fake.stop();
    const { queue } = bench([configOf(fake, 'cocina')], { breakerMs: 60_000 });
    await queue.whenSettled(queue.enqueue(toKitchen('Uno')).id);

    await fake.start();
    await queue.check('cocina');
    expect((await queue.whenSettled(queue.enqueue(toKitchen('Dos')).id)).state).toBe('printed');
  });
});
