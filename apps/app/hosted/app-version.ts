import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The tablet app's version, counted from the min_app notes at build time (TM-1931), by the same
 * rule as the server's least app (`tamal_contracts.versions`): 0.(min_app base + min_app notes).0.
 * The server and the app are built from one commit, so the app always meets the server's least.
 * `package.json`'s version is not read: it stays 0.0.0.
 */
export const CHANGES_DIR = fileURLToPath(
  new URL('../../../packages/api-contracts/src/tamal_contracts/changes', import.meta.url),
);

const NOTE = /^TM-[0-9]+(?:-[a-z0-9]+)*\.md$/;

export type NoteKind = 'contract' | 'min_app';

export function isNote(name: string): boolean {
  return NOTE.test(name);
}

/** A missing or odd `bases.json` fails the build: a guessed base could put the app below one
 * already deployed. A missing note folder counts no notes. */
export function versionFromNotes(kind: NoteKind, changes: string = CHANGES_DIR): string {
  const bases: unknown = JSON.parse(readFileSync(path.join(changes, 'bases.json'), 'utf8'));
  const base = (bases as Record<string, unknown> | null)?.[kind];
  if (typeof base !== 'number' || !Number.isInteger(base) || base < 0) {
    throw new Error(`changes/bases.json has no whole number for "${kind}"`);
  }
  const folder = path.join(changes, kind);
  let names: string[] = [];
  try {
    names = readdirSync(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const notes = names.filter((name) => isNote(name) && statSync(path.join(folder, name)).isFile());
  return `0.${base + notes.length}.0`;
}
