import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * #1724: an e2e fake that fails the tablet's push with a server error says `Retry-After: 0`.
 * Without it the sync engine waits longer after each failed push (2 s, 4 s, 8 s... up to 2
 * minutes), so a test that waits for what the tablet pushes next waits on a pause that depends
 * on how many pushes failed before, that is on how fast the runner is: it fails at random on a
 * slow one. `keepSalesOnTablet` in `e2e/helpers.ts` is the shared fake; a spec with its own does
 * the same. A 429 fake sends its own `retry-after`, and is held to it too.
 *
 * The header counts only with the contract's error body (`{ error: { code, message, message_es,
 * details } }`): with any other body the client throws `bad_response` and never reads it.
 */
const E2E_DIR = join(__dirname, '..', 'e2e');
const PUSH = '/v1/pos/sync/push';
/** How many lines after the status the fake's headers may start. */
const HEADER_WITHIN = 3;
/** How far around the status the error body may be built: just before it, or just after. */
const BODY_BEFORE = 3;
const BODY_AFTER = 6;
const ERROR_BODY = /\{\s*error\b|\berror:\s*\{/;
/** `readErrorBody` takes no error without its Spanish message either. */
const SPANISH_MESSAGE = /\bmessage_es\b/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name.startsWith('.') ? [] : sourceFiles(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

/**
 * The 1-based lines of a source that faces the push and answers a 5xx or a 429 with no
 * `Retry-After` in the lines that follow it, or with no contract error body around it.
 */
export function failuresWithoutRetryAfter(source: string): number[] {
  if (!source.includes(PUSH)) return [];
  const lines = source.split('\n');
  const found: number[] = [];
  lines.forEach((line, index) => {
    if (!/\bstatus:\s*(5\d\d|429)\b/.test(line)) return;
    const after = lines.slice(index, index + 1 + HEADER_WITHIN).join('\n');
    const around = lines.slice(Math.max(0, index - BODY_BEFORE), index + 1 + BODY_AFTER).join('\n');
    const body = ERROR_BODY.test(around) && SPANISH_MESSAGE.test(around);
    if (!/retry-after/i.test(after) || !body) found.push(index + 1);
  });
  return found;
}

describe('e2e push failures are tried again at the next poll (#1724)', () => {
  it('flags a 500 for the push with no Retry-After', () => {
    const fake = [
      `if (path === '${PUSH}') {`,
      '  return new Response(body, {',
      '    status: 500,',
      "    headers: { 'Content-Type': 'application/json' },",
      '  });',
      '}',
    ].join('\n');
    expect(failuresWithoutRetryAfter(fake)).toEqual([3]);
  });

  it('takes one that says Retry-After, in either spelling, with the error body', () => {
    const fake = [
      `if (path === '${PUSH}') {`,
      "  const error = { code: 'internal', message: 'e2e', message_es: 'e2e', details: [] };",
      '  return new Response(JSON.stringify({ error }), {',
      '    status: 500,',
      "    headers: { 'Content-Type': 'application/json', 'Retry-After': '0' },",
      '  });',
      '}',
      'route.fulfill({',
      '  status: 429,',
      "  headers: { 'retry-after': '3' },",
      "  contentType: 'application/json',",
      '  body: JSON.stringify({',
      "    error: { code: 'rate_limited', message: 'wait', message_es: 'espera', details: [] },",
      '  }),',
      '});',
    ].join('\n');
    expect(failuresWithoutRetryAfter(fake)).toEqual([]);
  });

  it('flags a Retry-After whose body is not the contract error (the client never reads it)', () => {
    const fake = [
      `route.fulfill({ url: '${PUSH}',`,
      '  status: 429,',
      "  headers: { 'retry-after': '3' },",
      "  contentType: 'application/json',",
      "  body: JSON.stringify({ code: 'rate_limited', message: 'wait' }),",
      '});',
    ].join('\n');
    expect(failuresWithoutRetryAfter(fake)).toEqual([2]);
    const noSpanish = fake.replace(
      "{ code: 'rate_limited', message: 'wait' }",
      "{ error: { code: 'rate_limited', message: 'wait' } }",
    );
    expect(failuresWithoutRetryAfter(noSpanish)).toEqual([2]);
  });

  it('leaves alone a file that never faces the push', () => {
    expect(failuresWithoutRetryAfter("route.fulfill({ status: 500, body: '' });")).toEqual([]);
  });

  it('finds the push fakes', () => {
    const facing = sourceFiles(E2E_DIR).filter((file) => readFileSync(file, 'utf8').includes(PUSH));
    expect(facing.length).toBeGreaterThan(5);
  });

  it('has no push fake that fails without Retry-After', () => {
    const offenders = sourceFiles(E2E_DIR).flatMap((file) =>
      failuresWithoutRetryAfter(readFileSync(file, 'utf8')).map(
        (line) => `${relative(join(E2E_DIR, '..'), file)}:${line}`,
      ),
    );
    expect(
      offenders,
      `give 'Retry-After': '0' and the contract error body (with message_es) to: ${offenders.join(', ')}`,
    ).toEqual([]);
  });
});
