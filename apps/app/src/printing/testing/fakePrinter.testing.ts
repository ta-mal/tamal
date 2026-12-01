import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { Dialect } from '@tamal/escpos';

/**
 * A printer for the tests: it listens on a real port, keeps what it is sent as a real
 * printer would put it on paper, answers the status questions and the end-of-job mark of
 * its dialect, and can be told to misbehave in each way a printer in a kitchen does.
 *
 *   healthy                 answers status, confirms every job
 *   silent                  takes jobs, never answers anything (the cheapest printers)
 *   no confirmation         answers status, ignores the end-of-job mark
 *   cover open, no paper    says so when asked, before a job
 *   paper ends mid-ticket   takes part of a job, then reports no paper and confirms nothing
 *   stalls mid-ticket       takes the job and stops answering anything
 *   hangs up mid-ticket     closes the connection after some bytes of the job
 *   switched off            `stop()`: nothing listens, a connection is refused
 */
export interface FakePrinterState {
  coverOpen: boolean;
  paperOut: boolean;
  paperLow: boolean;
  /** Not accepting print data for a reason it does not name (FEED held, set offline). */
  offline: boolean;
  cutterError: boolean;
}

export type MidJobTrouble = 'paperOut' | 'stall' | 'hangUp';

export interface FakePrinterOptions {
  dialect?: Dialect;
  /** False: never answers a status question. */
  answersStatus?: boolean;
  /** False: never answers the end-of-job mark. */
  confirms?: boolean;
  /** How long "printing" takes before the mark is answered. */
  printMs?: number;
}

const DLE = 0x10;
const EOT = 0x04;
const ESC = 0x1b;
const GS = 0x1d;

export class FakePrinter {
  readonly dialect: Dialect;
  answersStatus: boolean;
  confirms: boolean;
  printMs: number;
  readonly state: FakePrinterState = {
    coverOpen: false,
    paperOut: false,
    paperLow: false,
    offline: false,
    cutterError: false,
  };
  /** What came out on paper: the print data of each connection that sent any, in order. */
  readonly jobs: Uint8Array[] = [];
  /** How many connections were accepted, whatever they sent. */
  connections = 0;

  private server: Server | null = null;
  private sockets = new Set<Socket>();
  private trouble: { afterBytes: number; kind: MidJobTrouble } | null = null;
  private stalled = false;
  private counter = 0;
  private listeningPort = 0;

  constructor(options: FakePrinterOptions = {}) {
    this.dialect = options.dialect ?? 'escpos';
    this.answersStatus = options.answersStatus ?? true;
    this.confirms = options.confirms ?? true;
    this.printMs = options.printMs ?? 0;
  }

  get port(): number {
    return this.listeningPort;
  }

  get target(): { transport: 'tcp'; host: string; port: number } {
    return { transport: 'tcp', host: '127.0.0.1', port: this.listeningPort };
  }

  /** Switches the printer on. The same port every time it is switched back on. */
  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer((socket) => {
        this.accept(socket);
      });
      server.once('error', reject);
      server.listen(this.listeningPort, '127.0.0.1', () => {
        this.listeningPort = (server.address() as AddressInfo).port;
        this.server = server;
        resolve();
      });
    });
  }

  /** Switches the printer off: open connections drop and new ones are refused. */
  stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    if (server === null) return Promise.resolve();
    return new Promise((resolve) =>
      server.close(() => {
        resolve();
      }),
    );
  }

  /** The next job goes wrong after this many bytes of print data. */
  failNextJob(kind: MidJobTrouble, afterBytes = 20): void {
    this.trouble = { afterBytes, kind };
  }

  /** A person fixed it: paper in, cover closed, power cycled. */
  recover(): void {
    Object.assign(this.state, {
      coverOpen: false,
      paperOut: false,
      paperLow: false,
      offline: false,
      cutterError: false,
    });
    this.stalled = false;
    this.trouble = null;
  }

  /** Everything printed so far as text (latin1), for a quick look in a test. */
  get paper(): string {
    return this.jobs.map((job) => Buffer.from(job).toString('latin1')).join('\n---\n');
  }

  private accept(socket: Socket): void {
    this.connections += 1;
    this.sockets.add(socket);
    const printed: number[] = [];
    let recorded = false;
    const record = () => {
      if (printed.length === 0) return;
      const job = Uint8Array.from(printed);
      if (recorded) this.jobs[this.jobs.length - 1] = job;
      else this.jobs.push(job);
      recorded = true;
    };
    socket.on('error', () => undefined);
    socket.on('close', () => {
      this.sockets.delete(socket);
    });
    socket.on('data', (chunk: Buffer) => {
      const bytes = [...chunk];
      for (let i = 0; i < bytes.length; i++) {
        const used = this.command(bytes, i, socket);
        if (used > 0) {
          i += used - 1;
          continue;
        }
        if (this.state.paperOut || this.stalled) continue; // nothing reaches the paper
        printed.push(bytes[i] ?? 0);
        if (this.trouble !== null && printed.length >= this.trouble.afterBytes) {
          const { kind } = this.trouble;
          this.trouble = null;
          if (kind === 'paperOut') this.state.paperOut = true;
          if (kind === 'stall') this.stalled = true;
          if (kind === 'hangUp') {
            record();
            socket.destroy();
            return;
          }
        }
      }
      record();
    });
  }

  /** Handles a status question or a mark at `bytes[i]`. Gives how many bytes it took, or 0. */
  private command(bytes: readonly number[], i: number, socket: Socket): number {
    const [a, b, c, d] = bytes.slice(i, i + 4);
    if (this.dialect === 'escpos') {
      if (a === DLE && b === EOT && c !== undefined) {
        // Real time: answered even when the printer cannot print.
        if (this.answersStatus && !this.stalled) socket.write(Uint8Array.of(this.realtime(c)));
        return 3;
      }
      if (a === GS && b === 0x72 && c === 1) {
        // In order with the print data: a printer that stopped never gets to it.
        this.confirm(socket, Uint8Array.of(this.state.paperLow ? 0x03 : 0x00));
        return 3;
      }
      return 0;
    }
    if (a === ESC && b === 0x06 && c === 0x01) {
      if (this.answersStatus && !this.stalled) socket.write(this.starStatus());
      return 3;
    }
    if (a === ESC && b === GS && c === 0x03 && d === 1) {
      const [n1 = 0, n2 = 0] = bytes.slice(i + 4, i + 6);
      this.counter = (this.counter + 1) % 256;
      this.confirm(socket, Uint8Array.of(ESC, GS, 0x03, 1, n1, n2, this.counter, 0));
      return 6;
    }
    return 0;
  }

  private confirm(socket: Socket, answer: Uint8Array): void {
    if (!this.confirms || this.stalled || this.state.paperOut || this.state.coverOpen) return;
    setTimeout(() => {
      if (!socket.destroyed) socket.write(answer);
    }, this.printMs);
  }

  /** The answer to `DLE EOT n`: one byte, `0xx1xx10`. */
  private realtime(n: number): number {
    const { coverOpen, paperOut, paperLow, offline, cutterError } = this.state;
    const notPrinting = coverOpen || paperOut || offline || cutterError;
    let byte = 0x12;
    if (n === 1 && notPrinting) byte |= 0x08;
    if (n === 2) byte |= (coverOpen ? 0x04 : 0) | (paperOut ? 0x20 : 0) | (cutterError ? 0x40 : 0);
    if (n === 3 && cutterError) byte |= 0x08;
    if (n === 4) byte |= (paperOut ? 0x60 : 0) | (paperLow || paperOut ? 0x0c : 0);
    return byte;
  }

  /** The automatic status of a Star printer: nine bytes. */
  private starStatus(): Uint8Array {
    const { coverOpen, paperOut, paperLow, offline, cutterError } = this.state;
    const notPrinting = coverOpen || paperOut || offline || cutterError;
    return Uint8Array.of(
      0x23,
      0x86,
      (notPrinting ? 0x08 : 0) | (coverOpen ? 0x20 : 0),
      cutterError ? 0x08 : 0,
      0,
      (paperOut ? 0x08 : 0) | (paperLow ? 0x04 : 0),
      0,
      0,
      0,
    );
  }
}
