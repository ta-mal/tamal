/**
 * The text of a pairing QR is exactly `https://tamal.app/p#` + a `tamal_pair_` token of 43
 * base64url characters (contract 5.8). It carries no server address, so a printed fake QR cannot
 * send a tablet elsewhere; anything else is refused here, before any request.
 */
export const QR_PREFIX = 'https://tamal.app/p#';
const CODE = /^tamal_pair_[A-Za-z0-9_-]{43}$/;

export function isPairingCode(text: string): boolean {
  return CODE.test(text);
}

const TYPED = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;

/** A code typed on a register with no camera (contract 5.8, #319): `K7QM-4XD2`. */
export function isTypedCode(text: string): boolean {
  return TYPED.test(text);
}

/**
 * What a person typed, as the code the server takes: capitals, the dash written in, spaces and
 * dashes ignored. Null when it cannot be a code (nothing is sent then).
 */
export function typedCodeFromInput(text: string): string | null {
  const squeezed = text.toUpperCase().replace(/[\s-]/g, '');
  if (squeezed.length !== 8) return null;
  const code = `${squeezed.slice(0, 4)}-${squeezed.slice(4)}`;
  return isTypedCode(code) ? code : null;
}

/** The pairing code in a scanned QR, or null when it is not a Tamal pairing QR. */
// Spaces and line ends around the scanned text are dropped (some readers add one); the QR itself
// must still match exactly (docs/decisions/pos-auth-pairing.md, 2026-12-13, #627).
export function codeFromQrText(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith(QR_PREFIX)) return null;
  const code = trimmed.slice(QR_PREFIX.length);
  return isPairingCode(code) ? code : null;
}

/**
 * The code when the page was opened from the QR itself (a tablet's own camera opens the link,
 * which lands on `/p#<code>` of the web build), else null.
 */
export function codeFromLocation(pathname: string, hash: string): string | null {
  if (pathname !== '/p') return null;
  const code = hash.replace(/^#/, '');
  return isPairingCode(code) ? code : null;
}
