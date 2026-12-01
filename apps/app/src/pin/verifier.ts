import type { PinVerifier } from '@tamal/api-client';

/**
 * Checks a PIN against the verifier the server put in the snapshot, with no network.
 *
 * The contract's scheme (`PinVerifier`): PBKDF2 with HMAC-SHA-256, the person's own salt and
 * at least 100,000 rounds. The device derives the same bytes from what was typed and compares
 * them with the stored ones. The PIN itself is never on the device.
 *
 * - The derivation is the browser's own (WebCrypto `deriveBits`): it runs in the engine's
 *   native code, off the thread that draws the screen, so 100,000 rounds never freeze a tap.
 * - The comparison takes the same time whichever byte differs.
 * - The typed PIN arrives as bytes and is overwritten with zeros before this returns. A
 *   JavaScript string cannot be erased, so the PIN is never made into one.
 *
 * What this cannot do is make a 4-digit PIN strong: someone who copies the verifier off the
 * device can try all 10,000 PINs in seconds. The defence against that is keeping the device's
 * files out of reach, and it is stated in docs/tamal/08-pairing-and-login.md.
 */

/** The verifier is not one this app can check: a newer scheme, or a damaged value. */
export class UnsupportedVerifierError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedVerifierError';
  }
}

const MIN_ITERATIONS = 100_000;
/** A value from the server is still a value from outside: this bounds the work it can ask. */
const MAX_ITERATIONS = 5_000_000;
const MIN_SALT_BYTES = 8;
const MIN_HASH_BYTES = 16;
const MAX_HASH_BYTES = 64;
export const MIN_PIN_DIGITS = 4;
export const MAX_PIN_DIGITS = 6;

function fromBase64(value: string, what: string): Uint8Array<ArrayBuffer> {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    throw new UnsupportedVerifierError(`The ${what} of a PIN verifier is not base64.`);
  }
}

interface ParsedVerifier {
  iterations: number;
  salt: Uint8Array<ArrayBuffer>;
  hash: Uint8Array<ArrayBuffer>;
}

/** The verifier as bytes, or an `UnsupportedVerifierError` when this app cannot check it. */
export function parseVerifier(verifier: PinVerifier): ParsedVerifier {
  const algo: string = verifier.algo ?? 'pbkdf2-sha256';
  if (algo !== 'pbkdf2-sha256') {
    throw new UnsupportedVerifierError(`Unknown PIN scheme: ${algo}.`);
  }
  const { iterations } = verifier;
  if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
    throw new UnsupportedVerifierError('The rounds of a PIN verifier are out of range.');
  }
  const salt = fromBase64(verifier.salt_b64, 'salt');
  const hash = fromBase64(verifier.hash_b64, 'hash');
  if (salt.length < MIN_SALT_BYTES) {
    throw new UnsupportedVerifierError('The salt of a PIN verifier is too short.');
  }
  if (hash.length < MIN_HASH_BYTES || hash.length > MAX_HASH_BYTES) {
    throw new UnsupportedVerifierError('The hash of a PIN verifier has an unexpected length.');
  }
  return { iterations, salt, hash };
}

/** True when both hold the same bytes. Looks at every byte whatever it finds on the way. */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  // The lengths are not secret: both are the length of a SHA-256 output.
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    difference |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return difference === 0;
}

/** The typed digits (0 to 9) as the bytes a PIN is hashed from: their ASCII characters. */
export function pinBytes(digits: readonly number[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(digits.length);
  digits.forEach((digit, index) => {
    bytes[index] = 0x30 + digit;
  });
  return bytes;
}

/** True when the bytes are 4 to 6 ASCII digits: the only thing a PIN can be. */
export function isPin(pin: Uint8Array): boolean {
  if (pin.length < MIN_PIN_DIGITS || pin.length > MAX_PIN_DIGITS) return false;
  return pin.every((byte) => byte >= 0x30 && byte <= 0x39);
}

/**
 * A short name for one verifier, to notice that a person's PIN was changed (the attempt
 * counter and the remembered length belong to the old one). Not reversible and not secret:
 * 32 bits of a plain hash of values that are on the device anyway.
 */
export function verifierTag(verifier: PinVerifier): string {
  const text = `${verifier.iterations}|${verifier.salt_b64}|${verifier.hash_b64}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** WebCrypto, or null where the page has none (a page served over plain http). */
export function webCrypto(): SubtleCrypto | null {
  return typeof crypto !== 'undefined' && typeof crypto.subtle !== 'undefined'
    ? crypto.subtle
    : null;
}

/**
 * Whether `pin` is the PIN of this verifier. `pin` is filled with zeros before the answer.
 *
 * Throws `UnsupportedVerifierError` when the verifier cannot be checked here, also when the
 * page has no WebCrypto. Never logs, and no error it throws carries the PIN or the hash.
 */
export async function verifyPin(
  pin: Uint8Array<ArrayBuffer>,
  verifier: PinVerifier,
  subtle: SubtleCrypto | null = webCrypto(),
): Promise<boolean> {
  try {
    const { iterations, salt, hash } = parseVerifier(verifier);
    if (subtle === null) {
      throw new UnsupportedVerifierError('This page cannot check a PIN: it has no WebCrypto.');
    }
    // What is not a PIN still costs a full derivation: the answer takes the same time.
    const candidate = isPin(pin) ? pin : new Uint8Array(MIN_PIN_DIGITS);
    const key = await subtle.importKey('raw', candidate, 'PBKDF2', false, ['deriveBits']);
    const derived = new Uint8Array(
      await subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
        key,
        hash.length * 8,
      ),
    );
    const same = constantTimeEqual(derived, hash) && isPin(pin);
    derived.fill(0);
    return same;
  } finally {
    pin.fill(0);
  }
}
