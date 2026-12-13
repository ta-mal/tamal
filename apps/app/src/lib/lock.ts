const chains = new Map<string, Promise<unknown>>();

/**
 * Runs `work` alone among every tab of this browser that asks for the same `name` (Web Locks),
 * so a read-then-write of one stored count cannot interleave with another tab's. Where Web
 * Locks do not exist it still serialises this page's own callers.
 */
export async function exclusive<T>(name: string, work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (locks !== undefined) return locks.request(`tamal:${name}`, work);
  const run = (chains.get(name) ?? Promise.resolve()).then(work, work);
  chains.set(
    name,
    run.catch(() => undefined),
  );
  return run;
}
