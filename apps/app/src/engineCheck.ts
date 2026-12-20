/**
 * #1207: a start-up check of the browser engine. The POS layouts use CSS `:has()` and container
 * queries (Chrome 105+, the Android System WebView minimum in `docs/decisions/pos-sync.md`); on
 * an engine without them the screens break, so the app says what to do instead of showing a
 * broken layout. Feature tests, never the user agent: a capable engine is never refused for
 * what it calls itself.
 */

/** What the check needs of `CSS`; a test passes a stub. */
export interface CssSupport {
  supports(condition: string): boolean;
}

/** One CSS feature the screens rely on, as a `CSS.supports` condition. */
const REQUIRED_CSS: readonly string[] = [
  // `.row:has(...)` in the order, floor and pay layouts.
  'selector(:has(*))',
  // `container: shell / inline-size` in the app frame.
  'container-type: inline-size',
];

/**
 * True when the engine lacks a feature the layouts need. An engine with no `CSS.supports` at all
 * is older than every one we ask for. Any other failure of the check means "can't tell", and the
 * app starts: only a clear "no" stops it.
 */
export function engineIsTooOld(css?: Partial<CssSupport>): boolean {
  const engine = css ?? (globalThis as { CSS?: Partial<CssSupport> }).CSS;
  if (typeof engine?.supports !== 'function') return true;
  try {
    return REQUIRED_CSS.some((condition) => !engine.supports?.(condition));
  } catch {
    return false;
  }
}
