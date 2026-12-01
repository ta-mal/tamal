import { isPosError } from '@tamal/pos-documents';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useServices } from '../../app/services';
import { q } from '../../local/index';
import { useLocal } from '../../local/react';
import { useUser } from '../../session/useSession';
import { es } from '../../strings';

/**
 * The device's clock, read again every `stepMs` and whenever the app comes back to the front.
 * For what is shown as time passed ("25 min"): one timer for the screen, not one per table.
 */
export function useNow(stepMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => {
      setNow(Date.now());
    };
    const timer = setInterval(tick, stepMs);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [stepMs]);
  return now;
}

/**
 * Whose order it is, in words: the waiter's name from the staff list on the device, or "Tú"
 * for the person at the screen. Null when the device does not know that person.
 */
export function useWho(): (staffId: string) => string | null {
  const user = useUser();
  const staff = useLocal(q.staff({ includeInactive: true }));
  const names = useMemo(
    () => new Map((staff.data ?? []).map((person) => [person.id, person.display_name])),
    [staff.data],
  );
  return useCallback(
    (staffId: string) => (staffId === user.id ? es.pos.you : (names.get(staffId) ?? null)),
    [names, user.id],
  );
}

/** What to tell the person when a command of the local store refused or failed. */
export function posErrorText(error: unknown): string {
  const known: Readonly<Record<string, string>> = es.pos.errors;
  return (isPosError(error) ? known[error.code] : undefined) ?? es.pos.errors.other;
}

/** Says, as a toast, why a command did not happen. For the `catch` of a tap. */
export function useSayError(): (error: unknown) => void {
  const { toasts } = useServices();
  return useCallback(
    (error: unknown) => {
      toasts.show({ text: posErrorText(error), tone: 'error' });
    },
    [toasts],
  );
}
