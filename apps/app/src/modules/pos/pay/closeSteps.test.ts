import { describe, expect, it, vi } from 'vitest';
import { closeSteps, type Says } from './closeSteps';

const says: Says = {
  kitchenFailed: (why) => `cocina: ${why}`,
  kitchenUnprinted: (station, why) => `sin ticket ${station}: ${why}`,
  printFailure: (reason) => reason,
  error: () => 'error',
};

function commands(
  failed: { reason: string }[] = [],
  unprinted: { stationName: string; reason: string }[] = [],
) {
  return {
    sendOrder: vi.fn(() => Promise.resolve({ failed, unprinted })),
    printReceipt: vi.fn(() => Promise.resolve({ ok: true as const })),
  };
}

// The stubs carry only what `closeSteps` reads.
const run = (c: ReturnType<typeof commands>) => c as unknown as Parameters<typeof closeSteps>[0];

describe('the steps after an order closed (#727)', () => {
  it('a person without pos.pay: the kitchen is sent, the receipt is never printed', async () => {
    const c = commands();
    const result = await closeSteps(run(c), 'o1', false, { kitchen: false, receipt: false }, says);
    expect(c.sendOrder).toHaveBeenCalledTimes(1);
    expect(c.printReceipt).not.toHaveBeenCalled();
    expect(result).toEqual({ kitchen: null, receipt: 'none' });
  });

  it('a person without pos.pay whose kitchen send fails: only the kitchen is flagged', async () => {
    const c = commands([{ reason: 'offline' }]);
    const result = await closeSteps(run(c), 'o1', false, { kitchen: false, receipt: false }, says);
    expect(c.printReceipt).not.toHaveBeenCalled();
    expect(result).toEqual({ kitchen: 'cocina: offline', receipt: 'none' });
  });

  it('a cashier: the kitchen is sent, then the receipt prints', async () => {
    const c = commands();
    const result = await closeSteps(run(c), 'o1', true, { kitchen: false, receipt: false }, says);
    expect(c.sendOrder).toHaveBeenCalledTimes(1);
    expect(c.printReceipt).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ kitchen: null, receipt: 'ok' });
  });

  it('says what the kitchen did before the receipt step starts', async () => {
    const c = commands([{ reason: 'offline' }]);
    const order: string[] = [];
    c.printReceipt.mockImplementation(() => {
      order.push('receipt');
      return Promise.resolve({ ok: true as const });
    });
    await closeSteps(run(c), 'o1', true, { kitchen: false, receipt: false }, says, (kitchen) =>
      order.push(`kitchen:${kitchen ?? 'ok'}`),
    );
    expect(order).toEqual(['kitchen:cocina: offline', 'receipt']);
  });

  it('a ticket that did not come out is said, counts as sent and is never retried (#1130)', async () => {
    const c = commands([], [{ stationName: 'Cocina', reason: 'paper_out' }]);
    const done = { kitchen: false, receipt: false };
    const result = await closeSteps(run(c), 'o1', true, done, says);
    expect(result.kitchen).toBe('sin ticket Cocina: paper_out');
    expect(done.kitchen).toBe(true);
    expect(c.printReceipt).toHaveBeenCalledTimes(1);
  });

  it('a retry never clears the warning of a ticket that did not come out (#1148)', async () => {
    const c = commands([], [{ stationName: 'Cocina', reason: 'paper_out' }]);
    const done: Parameters<typeof closeSteps>[3] = { kitchen: false, receipt: false };
    await closeSteps(run(c), 'o1', true, done, says);
    // The retry has no kitchen step to redo (the dish is sent), yet the dish is still not on paper.
    const retry = await closeSteps(run(c), 'o1', true, done, says);
    expect(c.sendOrder).toHaveBeenCalledTimes(1);
    expect(retry.kitchen).toBe('sin ticket Cocina: paper_out');
  });

  it('a retry redoes only what did not go', async () => {
    const c = commands();
    await closeSteps(run(c), 'o1', true, { kitchen: true, receipt: true }, says);
    expect(c.sendOrder).not.toHaveBeenCalled();
    expect(c.printReceipt).not.toHaveBeenCalled();
  });
});
