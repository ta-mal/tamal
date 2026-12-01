/**
 * Text exactly as the server's merge engine writes it, for the two places where a tie between
 * two versions of a fact is settled by comparing them as text (contract section 5.1, rule 2).
 * Which value wins a tie means nothing; that the device and the server pick the same one does.
 *
 * - `pythonJson`: Python's `json.dumps(value, sort_keys=True)`: keys in order, `", "` and
 *   `": "` between things, and everything outside ASCII written as `\uXXXX`.
 * - `compareCodePoints`: how Python orders two strings. JavaScript's `<` compares UTF-16 units,
 *   which puts an emoji before `ｅ` (U+FF45) where Python puts it after.
 */

export type JsonText =
  null | boolean | number | string | readonly JsonText[] | { readonly [key: string]: JsonText };

const SHORT_ESCAPES: Readonly<Record<string, string>> = {
  '"': '\\"',
  '\\': '\\\\',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '\b': '\\b',
  '\f': '\\f',
};

function pythonString(text: string): string {
  let out = '"';
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    const code = text.charCodeAt(i);
    const short = SHORT_ESCAPES[char];
    if (short !== undefined) out += short;
    else if (code < 0x20 || code > 0x7e) out += `\\u${code.toString(16).padStart(4, '0')}`;
    else out += char;
  }
  return `${out}"`;
}

export function pythonJson(value: JsonText): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new RangeError(`not a whole number: ${value}`);
    return String(value);
  }
  if (typeof value === 'string') return pythonString(value);
  if (Array.isArray(value)) return `[${(value as readonly JsonText[]).map(pythonJson).join(', ')}]`;
  const object = value as Readonly<Record<string, JsonText>>;
  const keys = Object.keys(object).sort(compareCodePoints);
  return `{${keys.map((key) => `${pythonString(key)}: ${pythonJson(object[key] ?? null)}`).join(', ')}}`;
}

/** Negative when `a` sorts first, by Unicode code point, as Python compares strings. */
export function compareCodePoints(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const x = a.codePointAt(i) ?? 0;
    const y = b.codePointAt(j) ?? 0;
    if (x !== y) return x - y;
    i += x > 0xffff ? 2 : 1;
    j += y > 0xffff ? 2 : 1;
  }
  return a.length - i - (b.length - j);
}

const PLAIN_DECIMAL = /^(-?)([0-9]+)(?:\.([0-9]+))?$/;

/**
 * A decimal string in the server's shortest form: `"010.50"` is `"10.5"`, `"3.0"` is `"3"`.
 * The value is the same; only the text the server would send back.
 */
export function wireDecimal(value: string): string {
  const match = PLAIN_DECIMAL.exec(value);
  if (match === null) throw new RangeError(`not a plain decimal string: ${value}`);
  const whole = (match[2] ?? '').replace(/^0+(?=\d)/, '');
  const fraction = (match[3] ?? '').replace(/0+$/, '');
  const text = fraction === '' ? whole : `${whole}.${fraction}`;
  return text === '0' ? '0' : `${match[1] ?? ''}${text}`;
}
