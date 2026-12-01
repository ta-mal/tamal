/**
 * UUID version 7 (RFC 9562): 48 bits of Unix time in milliseconds, 12 bits of counter, then
 * random bits. The POS makes its own ids so nothing waits for the server (contract section 1,
 * rule 5). An id is made once and never reused.
 *
 * Ids made here sort in the order they were made, also inside one millisecond and also when
 * the device's clock is set back (RFC 9562, section 6.2, a counter in `rand_a`). That matters
 * because the contract breaks a tie between two lines created at the same instant by their
 * id: two dishes saved in the same millisecond stay in the order they were tapped.
 */
let lastMs = -1;
let counter = 0;

export function uuidv7(nowMs: number = Date.now()): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);

  if (nowMs > lastMs) {
    lastMs = nowMs;
    // Starts in the lower half, so thousands of ids fit in the same millisecond.
    counter = (((bytes[6] ?? 0) & 0x07) << 8) | (bytes[7] ?? 0);
  } else {
    counter += 1;
    if (counter > 0xfff) {
      // The counter is full: borrow the next millisecond rather than repeat or go back.
      lastMs += 1;
      counter = 0;
    }
  }

  // Bytes 0 to 5: the timestamp, big-endian. Division, not shifts: shifts are 32-bit in JS.
  let time = lastMs;
  for (let i = 5; i >= 0; i--) {
    bytes[i] = time % 256;
    time = Math.floor(time / 256);
  }
  bytes[6] = 0x70 | (counter >> 8); // version 7, then the top 4 bits of the counter
  bytes[7] = counter & 0xff;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80; // variant 10

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
