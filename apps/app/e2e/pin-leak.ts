/**
 * Finds a PIN in what the server sent to the tablet, without matching it inside a random id,
 * a timestamp or another number that merely contains the same digits (TM-2006: the substring
 * check `not.toContain('48151')` failed on such a hit).
 *
 * A body that parses as JSON is walked: every string value and key is searched for the PIN as a
 * whole token, and a number value equal to the PIN counts. A body that is not JSON is searched
 * as one string. A "whole token" is the PIN with no letter, digit, `_` or `-` right next to it
 * (so ids, hex and UUID parts do not match) and no `.` before it or `.digit` after it (so a
 * fraction of a second does not match); "PIN: 48151." and `"pin":"48151"` still do.
 */
export function pinLeaks(bodies: readonly string[], pin: string): string[] {
  const token = new RegExp(`(?<![\\w.-])${pin}(?![\\w-]|\\.\\d)`);
  const found: string[] = [];
  const walk = (value: unknown, where: string): void => {
    if (typeof value === 'string') {
      if (token.test(value)) found.push(`${where} = ${JSON.stringify(value)}`);
    } else if (typeof value === 'number') {
      if (String(value) === pin) found.push(`${where} = ${value}`);
    } else if (Array.isArray(value)) {
      value.forEach((v, i) => {
        walk(v, `${where}[${i}]`);
      });
    } else if (value !== null && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        if (token.test(k)) found.push(`${where}.${k} (key)`);
        walk(v, `${where}.${k}`);
      }
    }
  };
  bodies.forEach((body, i) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      if (token.test(body)) found.push(`body ${i} (not JSON)`);
      return;
    }
    walk(parsed, `body ${i}`);
  });
  return found;
}
