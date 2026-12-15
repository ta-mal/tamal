import { encode } from 'uqr';

/** The modules of a QR code for `text` (error correction M): its size and whether one is dark. */
export function qrMatrix(text: string): { size: number; dark: (x: number, y: number) => boolean } {
  const qr = encode(text, { ecc: 'M' });
  return { size: qr.size, dark: (x, y) => qr.data[y]?.[x] === true };
}

/** An SVG path of the dark modules, with the four-module quiet zone scanners need. */
export function qrPath(text: string): { size: number; path: string } {
  const quiet = 4;
  const { size, dark } = qrMatrix(text);
  let d = '';
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (dark(x, y)) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
    }
  }
  return { size: size + quiet * 2, path: d };
}
