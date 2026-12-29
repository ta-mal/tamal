import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const SRC = join(__dirname, '..');

/** A copy scoped to one screen leaves the hidden text on show everywhere else (#2075). */
it('.sr-only is defined once, for the whole app', () => {
  const uses = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.css'))
    .flatMap((path) =>
      (readFileSync(join(SRC, path), 'utf8').match(/^.*\.sr-only\b.*$/gm) ?? []).map(
        (line) => `${path}: ${line.trim()}`,
      ),
    );
  expect(uses).toEqual([join('styles', 'app.css') + ': .sr-only {']);
});
