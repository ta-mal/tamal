import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncState } from '../local/sync';
import { noteServerTime, resetServerClock, startStamping, stampNow } from '../local/serverClock';
import { mount, render } from '../modules/pos/order/hookHarness.testing';
import { SyncNote } from './SyncNote';
import { WaitingLine } from './WaitingLine';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('../modules/pos/order/hookHarness.testing')).hooks,
}));

const fake = vi.hoisted(() => ({ state: { value: null as SyncState | null } }));

vi.mock('../local/store', () => ({ useSyncState: () => fake.state.value }));
vi.mock('./uploadNotice', () => ({ useUploadedNotice: () => null }));
vi.mock('./TabletsPanel', () => ({ TabletsPanel: () => null }));

/**
 * TM-2153: what waits to go up is stamped (`queued_at`) with the server's clock as the PIN
 * session knows it, so "N sin subir" and "más de 24 horas" read its age on that same clock, not
 * on the tablet's own (hours off on a tablet whose hour is wrong).
 */
const NOW = Date.parse('2026-12-28T10:00:00Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The tablet's clock reads `NOW + skewMs`; the pull measured it and a PIN started stamping. */
function tabletOff(skewMs: number): void {
  vi.useFakeTimers({ now: NOW + skewMs });
  noteServerTime(new Date(NOW).toISOString(), NOW + skewMs);
  noteServerTime(new Date(NOW).toISOString(), NOW + skewMs);
  startStamping();
}

function syncWith(oldestQueuedAt: number, problem: SyncState['problem']): void {
  fake.state.value = {
    active: true,
    phase: 'idle',
    hasSnapshot: true,
    problem,
    lastSyncedAt: 1,
    changes: 0,
    leftover: false,
    outbox: {
      misplaced: 0,
      waiting: 1,
      refused: 0,
      elsewhere: 0,
      cashWaiting: 0,
      cashRefused: 0,
      cashElsewhere: 0,
      oldestQueuedAt,
      problem: null,
      retryAt: null,
    },
  };
}

/** Whether the rendered tree holds an element with this `data-testid`. */
function has(node: ReactNode, testId: string): boolean {
  if (Array.isArray(node)) return node.some((child: ReactNode) => has(child, testId));
  if (node === null || typeof node !== 'object' || !('props' in node)) return false;
  const props = node.props as { 'data-testid'?: string; children?: ReactNode };
  return props['data-testid'] === testId || has(props.children, testId);
}

beforeEach(() => {
  mount();
});

afterEach(() => {
  resetServerClock();
  vi.useRealTimers();
});

describe('WaitingLine reads the wait on the stamping clock (TM-2153)', () => {
  it('a tablet 3 h behind still says orders have waited over 10 minutes', () => {
    tabletOff(-3 * HOUR);
    syncWith(stampNow() - 11 * MINUTE, 'unreachable');
    const line = render(() => WaitingLine());
    expect(has(line, 'waiting-line')).toBe(true);
  });

  it('a tablet 3 h ahead says nothing about a change saved a moment ago', () => {
    tabletOff(3 * HOUR);
    syncWith(stampNow() - MINUTE, 'unreachable');
    expect(render(() => WaitingLine())).toBeNull();
  });
});

describe('SyncNote reads "más de 24 horas" on the stamping clock (TM-2153)', () => {
  it('a tablet 27 h ahead does not call a change saved a moment ago late', () => {
    tabletOff(27 * HOUR);
    syncWith(stampNow() - MINUTE, null);
    const note = render(() => SyncNote({}));
    expect(has(note, 'outbox-count')).toBe(true);
    expect(has(note, 'outbox-late')).toBe(false);
  });

  it('a tablet 27 h behind calls a change saved 25 hours ago late', () => {
    tabletOff(-27 * HOUR);
    syncWith(stampNow() - 25 * HOUR, null);
    const note = render(() => SyncNote({}));
    expect(has(note, 'outbox-late')).toBe(true);
  });
});
