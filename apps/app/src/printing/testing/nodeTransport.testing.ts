import { connect, type Socket } from 'node:net';
import {
  type PrinterConnection,
  PrinterError,
  type PrinterErrorCode,
  type PrinterTransport,
} from '../../platform';

/**
 * A printer transport over Node's sockets, for the tests: the same conversation the native
 * shells hold (Swift, Java, Rust), so the driver and the queue are tested against real TCP
 * and a fake printer that listens on a real port.
 */

const CODES: Readonly<Record<string, PrinterErrorCode>> = {
  ECONNREFUSED: 'refused',
  ETIMEDOUT: 'timeout',
  EHOSTUNREACH: 'unreachable',
  ENETUNREACH: 'unreachable',
  ENOTFOUND: 'unreachable',
  EAI_AGAIN: 'unreachable',
  ECONNRESET: 'closed',
  EPIPE: 'closed',
  ERR_STREAM_DESTROYED: 'closed',
  ERR_SOCKET_CLOSED: 'closed',
};

function toError(error: unknown): PrinterError {
  const code = (error as NodeJS.ErrnoException).code ?? '';
  return new PrinterError(CODES[code] ?? 'failed', (error as Error).message);
}

function wrap(socket: Socket): PrinterConnection {
  let received = Buffer.alloc(0);
  let ended: PrinterError | null = null;
  let wake: (() => void) | null = null;
  const notify = () => {
    const waiting = wake;
    wake = null;
    waiting?.();
  };
  socket.on('data', (chunk: Buffer) => {
    received = Buffer.concat([received, chunk]);
    notify();
  });
  socket.on('error', (error) => {
    ended ??= toError(error);
    notify();
  });
  socket.on('close', () => {
    ended ??= new PrinterError('closed', 'The printer closed the connection.');
    notify();
  });

  return {
    write(bytes, timeoutMs) {
      if (ended !== null) return Promise.reject(ended);
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new PrinterError('timeout', 'The printer stopped taking data.'));
        }, timeoutMs);
        socket.write(bytes, (error) => {
          clearTimeout(timer);
          if (error) reject(toError(error));
          else resolve();
        });
      });
    },
    read(maxBytes, timeoutMs) {
      return new Promise<Uint8Array>((resolve, reject) => {
        const deliver = (): boolean => {
          if (received.length > 0) {
            const chunk = received.subarray(0, maxBytes);
            received = received.subarray(chunk.length);
            resolve(Uint8Array.from(chunk));
            return true;
          }
          if (ended !== null) {
            reject(ended);
            return true;
          }
          return false;
        };
        if (deliver()) return;
        const timer = setTimeout(() => {
          wake = null;
          resolve(new Uint8Array());
        }, timeoutMs);
        wake = () => {
          clearTimeout(timer);
          deliver();
        };
      });
    },
    close() {
      socket.destroy();
      return Promise.resolve();
    },
  };
}

export const nodeTransport: PrinterTransport = {
  isAvailable: true,
  kinds: ['tcp'],
  async send(address, bytes, timeoutMs) {
    const connection = await this.connect({ transport: 'tcp', ...address }, timeoutMs);
    try {
      await connection.write(bytes, timeoutMs);
      return bytes.length;
    } finally {
      await connection.close();
    }
  },
  connect(target, timeoutMs) {
    return new Promise<PrinterConnection>((resolve, reject) => {
      const socket = connect({ host: target.host, port: target.port, noDelay: true });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new PrinterError('timeout', 'No answer from the printer in time.'));
      }, timeoutMs);
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.removeAllListeners('error');
        resolve(wrap(socket));
      });
      socket.once('error', (error) => {
        clearTimeout(timer);
        reject(toError(error));
      });
    });
  },
};
