import { encodeTicket, resolveProfile, text, type Ticket } from '@tamal/escpos';
import { afterEach, describe, expect, it } from 'vitest';
import { PrinterError, type PrinterTransport } from '../platform';
import { checkPrinter, type DriverTimings, runPrintJob } from './driver';
import { FakePrinter, type FakePrinterOptions } from './testing/fakePrinter.testing';
import { nodeTransport } from './testing/nodeTransport.testing';

/**
 * The driver against a printer that listens on a real port and misbehaves on purpose. Every
 * case asserts two things: what the driver claims, and what actually reached the paper.
 */

/** Short waits: the fake printer is on this machine and answers in a millisecond. */
const FAST: DriverTimings = {
  connectMs: 1000,
  statusMs: 150,
  writeMs: 1000,
  confirmBaseMs: 300,
  confirmPerLineMs: 0,
  readSliceMs: 40,
  lingerMs: 60,
};

const EPSON = resolveProfile({ model: 'epson', paper: 80 });
const STAR = resolveProfile({ model: 'star-line', paper: 80 });

const ticket: Ticket = {
  kind: 'kitchen',
  title: 'Comanda',
  blocks: [text('2 x Taco al pastor'), text('1 x Agua de piña'), text('** SIN CEBOLLA **')],
  copyLabel: 'REIMPRESIÓN',
};
const JOB = encodeTicket(ticket, EPSON);
const STAR_JOB = encodeTicket(ticket, STAR);

const printers: FakePrinter[] = [];
async function printer(options: FakePrinterOptions = {}): Promise<FakePrinter> {
  const fake = new FakePrinter(options);
  await fake.start();
  printers.push(fake);
  return fake;
}
afterEach(async () => {
  await Promise.all(printers.splice(0).map((fake) => fake.stop()));
});

const print = (fake: FakePrinter, job = JOB) =>
  runPrintJob(nodeTransport, fake.target, fake.dialect, job, { timings: FAST });

describe('a printer that answers', () => {
  it('prints and says so only when the printer confirmed the whole job', async () => {
    const fake = await printer();
    const outcome = await print(fake);
    expect(outcome).toMatchObject({ result: 'printed', status: { online: true, paperOut: false } });
    expect(fake.jobs).toEqual([JOB]);
  });

  it('waits for a slow printer instead of giving up on it', async () => {
    const fake = await printer({ printMs: 200 });
    expect((await print(fake)).result).toBe('printed');
  });

  it('carries a low roll along with a printed job', async () => {
    const fake = await printer();
    fake.state.paperLow = true;
    expect(await print(fake)).toMatchObject({ result: 'printed', status: { paperLow: true } });
  });

  it('speaks Star Line Mode to a Star printer', async () => {
    const fake = await printer({ dialect: 'star' });
    expect(await print(fake, STAR_JOB)).toMatchObject({
      result: 'printed',
      status: { online: true, coverOpen: false },
    });
    expect(fake.jobs).toEqual([STAR_JOB]);
  });
});

describe('a printer with a problem it can report', () => {
  it.each([
    ['paperOut', 'paper_out'],
    ['coverOpen', 'cover_open'],
    ['cutterError', 'fault'],
    ['offline', 'offline'],
  ] as const)('does not send the job when %s', async (flag, cause) => {
    const fake = await printer();
    fake.state[flag] = true;
    expect(await print(fake)).toMatchObject({ result: 'not_started', cause });
    expect(fake.jobs).toEqual([]);
  });

  it('does not send the job to a Star printer with its cover open', async () => {
    const fake = await printer({ dialect: 'star' });
    fake.state.coverOpen = true;
    expect(await print(fake, STAR_JOB)).toMatchObject({
      result: 'not_started',
      cause: 'cover_open',
    });
    expect(fake.jobs).toEqual([]);
  });
});

describe('a printer that does not answer', () => {
  it('sends the job and claims no more than "sent"', async () => {
    const fake = await printer({ answersStatus: false, confirms: false });
    expect(await print(fake)).toEqual({ result: 'sent', status: null });
    // Without the end-of-job mark: a printer that never answered may not know the command.
    expect(fake.jobs).toEqual([JOB]);
  });

  it('skips the question when told the printer is silent', async () => {
    const fake = await printer({ answersStatus: false, confirms: false });
    const started = Date.now();
    const outcome = await runPrintJob(nodeTransport, fake.target, 'escpos', JOB, {
      timings: FAST,
      askStatus: false,
    });
    expect(outcome).toEqual({ result: 'sent', status: null });
    expect(Date.now() - started).toBeLessThan(FAST.statusMs + FAST.lingerMs);
  });

  it('says "sent" for a printer that reports its state but not the end of a job', async () => {
    const fake = await printer({ confirms: false });
    expect(await print(fake)).toMatchObject({ result: 'sent', status: { online: true } });
    expect(fake.jobs).toEqual([JOB]);
  });
});

describe('a printer known to report its state but not the end of a job', () => {
  const quick = (fake: FakePrinter) =>
    runPrintJob(nodeTransport, fake.target, 'escpos', JOB, {
      timings: FAST,
      expectConfirmation: false,
    });

  it('is not waited for: the job goes without the mark and is "sent" at once', async () => {
    const fake = await printer({ confirms: false });
    const started = Date.now();
    expect(await quick(fake)).toMatchObject({ result: 'sent', status: { online: true } });
    expect(Date.now() - started).toBeLessThan(FAST.confirmBaseMs);
    expect(fake.jobs).toEqual([JOB]);
  });

  it('is still asked how it is first: no paper stops the job', async () => {
    const fake = await printer({ confirms: false });
    fake.state.paperOut = true;
    expect(await quick(fake)).toMatchObject({ result: 'not_started', cause: 'paper_out' });
    expect(fake.jobs).toEqual([]);
  });
});

describe('trouble in the middle of a ticket', () => {
  it('is uncertain, with the reason, when the paper ends', async () => {
    const fake = await printer();
    fake.failNextJob('paperOut', 20);
    expect(await print(fake)).toMatchObject({
      result: 'uncertain',
      cause: 'paper_out',
      status: { paperOut: true },
    });
    // Part of the ticket is on paper: sending it again by itself would print it twice.
    expect(fake.jobs).toHaveLength(1);
    expect(fake.jobs[0]?.length).toBe(20);
  });

  it('is uncertain when the printer stops answering', async () => {
    const fake = await printer();
    fake.failNextJob('stall', 30);
    expect(await print(fake)).toMatchObject({ result: 'uncertain', cause: 'no_confirmation' });
  });

  it('is uncertain when the printer hangs up', async () => {
    const fake = await printer();
    fake.failNextJob('hangUp', 10);
    expect(await print(fake)).toMatchObject({ result: 'uncertain', cause: 'closed' });
    expect(fake.jobs[0]?.length).toBe(10);
  });

  it('is uncertain when the connection stops taking the job', async () => {
    // The printer accepted the connection and its status was fine; then the write never ends.
    let writes = 0;
    const stuck: PrinterTransport = {
      ...nodeTransport,
      async connect(target, timeoutMs) {
        const connection = await nodeTransport.connect(target, timeoutMs);
        return {
          ...connection,
          write(bytes, writeTimeoutMs) {
            writes += 1;
            // The status questions go through; the job is the fifth write.
            if (bytes.length <= 3) return connection.write(bytes, writeTimeoutMs);
            return Promise.reject(new PrinterError('timeout', 'The printer stopped taking data.'));
          },
        };
      },
    };
    const fake = await printer();
    const outcome = await runPrintJob(stuck, fake.target, 'escpos', JOB, { timings: FAST });
    expect(outcome).toMatchObject({ result: 'uncertain', cause: 'timeout' });
    expect(writes).toBe(5);
  });
});

describe('a printer that cannot be reached', () => {
  it('says the connection was refused when the printer is off or the port is wrong', async () => {
    const fake = await printer();
    await fake.stop();
    expect(await print(fake)).toEqual({ result: 'not_started', cause: 'refused', status: null });
  });

  it.each(['timeout', 'unreachable'] as const)(
    "passes on the transport's reason: %s",
    async (code) => {
      const down: PrinterTransport = {
        ...nodeTransport,
        connect: () => Promise.reject(new PrinterError(code, 'no way there')),
      };
      const outcome = await runPrintJob(
        down,
        { transport: 'tcp', host: '192.168.1.50', port: 9100 },
        'escpos',
        JOB,
        { timings: FAST },
      );
      expect(outcome).toEqual({ result: 'not_started', cause: code, status: null });
    },
  );

  it('says a browser cannot print at all', async () => {
    const browser: PrinterTransport = {
      isAvailable: false,
      kinds: [],
      send: () => Promise.reject(new PrinterError('unavailable', 'no sockets')),
      connect: () => Promise.reject(new PrinterError('unavailable', 'no sockets')),
    };
    const outcome = await runPrintJob(
      browser,
      { transport: 'tcp', host: '192.168.1.50', port: 9100 },
      'escpos',
      JOB,
    );
    expect(outcome).toMatchObject({ result: 'not_started', cause: 'unavailable' });
  });

  it('closes the connection whatever happens', async () => {
    let closed = 0;
    const counting: PrinterTransport = {
      ...nodeTransport,
      async connect(target, timeoutMs) {
        const connection = await nodeTransport.connect(target, timeoutMs);
        return {
          ...connection,
          close() {
            closed += 1;
            return connection.close();
          },
        };
      },
    };
    const fake = await printer();
    await runPrintJob(counting, fake.target, 'escpos', JOB, { timings: FAST });
    fake.state.coverOpen = true;
    await runPrintJob(counting, fake.target, 'escpos', JOB, { timings: FAST });
    fake.recover();
    fake.failNextJob('hangUp', 5);
    await runPrintJob(counting, fake.target, 'escpos', JOB, { timings: FAST });
    expect(closed).toBe(3);
  });
});

describe('checkPrinter', () => {
  it('reads the state without printing anything', async () => {
    const fake = await printer();
    fake.state.paperOut = true;
    const check = await checkPrinter(nodeTransport, fake.target, 'escpos', { timings: FAST });
    expect(check).toMatchObject({ reachable: true, status: { paperOut: true } });
    expect(fake.jobs).toEqual([]);
  });

  it('tells a printer that is there but says nothing from one that is not there', async () => {
    const silent = await printer({ answersStatus: false });
    expect(await checkPrinter(nodeTransport, silent.target, 'escpos', { timings: FAST })).toEqual({
      reachable: true,
      status: null,
    });
    await silent.stop();
    expect(await checkPrinter(nodeTransport, silent.target, 'escpos', { timings: FAST })).toEqual({
      reachable: false,
      cause: 'refused',
    });
  });
});
