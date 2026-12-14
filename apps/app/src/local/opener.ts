import type { LocalDb } from '../db/types';

/**
 * The app's one local database, opened the first time someone needs it. A failed open is tried
 * again at the next need, and so is a database whose worker crashed (#675): it would fail every
 * call until the page was reloaded. A late crash of an old database leaves a newer one alone.
 */
export function cachedOpener(
  open: (onCrash: () => void) => Promise<LocalDb>,
): () => Promise<LocalDb> {
  let opened: Promise<LocalDb> | null = null;
  return () => {
    if (opened !== null) return opened;
    const attempt: Promise<LocalDb> = open(() => {
      if (opened === attempt) opened = null;
    }).catch((error: unknown) => {
      if (opened === attempt) opened = null;
      throw error;
    });
    opened = attempt;
    return attempt;
  };
}
