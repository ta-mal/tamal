import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CHANGES_DIR, isNote, versionFromNotes } from './app-version';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function changes(bases = '{"contract": 223, "min_app": 41}'): string {
  const root = mkdtempSync(path.join(tmpdir(), 'tamal-notes-'));
  made.push(root);
  mkdirSync(path.join(root, 'contract'));
  mkdirSync(path.join(root, 'min_app'));
  writeFileSync(path.join(root, 'bases.json'), bases);
  return root;
}

describe('the app version counted from the min_app notes (TM-1931)', () => {
  it('is the base with no notes: 0.41.0, the app version main had at the switch', () => {
    expect(versionFromNotes('min_app', changes())).toBe('0.41.0');
  });

  it('goes up by one for each note, and only for notes', () => {
    const root = changes();
    writeFileSync(path.join(root, 'min_app', 'TM-1900.md'), 'older apps misread x\n');
    expect(versionFromNotes('min_app', root)).toBe('0.42.0');
    writeFileSync(path.join(root, 'min_app', 'TM-1900-second-pr.md'), 'and y\n');
    for (const other of ['.gitkeep', 'README.md', 'tm-1.md', 'TM-1.txt']) {
      writeFileSync(path.join(root, 'min_app', other), '');
    }
    mkdirSync(path.join(root, 'min_app', 'TM-7.md'));
    expect(versionFromNotes('min_app', root)).toBe('0.43.0');
    expect(versionFromNotes('contract', root)).toBe('0.223.0');
  });

  it('fails the build when a note folder is missing instead of counting zero', () => {
    const root = changes();
    rmSync(path.join(root, 'min_app'), { recursive: true });
    expect(() => versionFromNotes('min_app', root)).toThrow(/ENOENT/);
  });

  it('fails the build on unreadable bases instead of guessing', () => {
    for (const bases of ['{"contract": 223}', '{"min_app": "41", "contract": 1}', '[]', 'null']) {
      expect(() => versionFromNotes('min_app', changes(bases))).toThrow(/bases\.json/);
    }
  });

  it('reads the notes the server reads, in the contract package', () => {
    const shipped = readdirSync(path.join(CHANGES_DIR, 'min_app')).filter(isNote).length;
    const base = (
      JSON.parse(readFileSync(path.join(CHANGES_DIR, 'bases.json'), 'utf8')) as {
        min_app: number;
      }
    ).min_app;
    expect(versionFromNotes('min_app')).toBe(`0.${base + shipped}.0`);
  });
});
