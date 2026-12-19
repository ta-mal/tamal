/**
 * The receipt photo of Nuevo gasto (#1116): the phone shrinks it before it goes up, so a ticket
 * takes a second on mobile data and the API's 5 MB limit is never near.
 *
 * Longest side 1600 px, JPEG at quality 0.8, and under 1 MB: a noisy picture is squeezed further
 * (quality, then size) until it fits. A picture the browser cannot read (a HEIC on a browser
 * without its codec) goes up as it is when it is within 5 MB, and the API reads its type from the
 * bytes.
 */
export const LONG_SIDE = 1600;
export const TARGET_BYTES = 1_000_000;
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const FIRST_QUALITY = 0.8;
/** Tried in order while the picture is still over `TARGET_BYTES`: [quality, share of the size]. */
const SQUEEZE: readonly (readonly [number, number])[] = [
  [0.65, 1],
  [0.5, 1],
  [0.5, 0.75],
  [0.4, 0.6],
  [0.3, 0.5],
];

/** A decoded picture that can draw itself again at another size. */
export interface Picture {
  width: number;
  height: number;
  toJpeg: (width: number, height: number, quality: number) => Promise<Blob>;
  close: () => void;
}
export type Decoder = (file: Blob) => Promise<Picture>;

export function fitWithin(width: number, height: number, longSide: number) {
  const scale = Math.min(1, longSide / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/** The browser's own: `createImageBitmap` (it applies the photo's rotation) and a canvas. */
export const browserDecoder: Decoder = async (file) => {
  const bitmap = await createImageBitmap(file);
  return {
    width: bitmap.width,
    height: bitmap.height,
    toJpeg: (width, height, quality) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (context === null) return Promise.reject(new Error('no canvas'));
      context.fillStyle = '#ffffff'; // a PNG's see-through corners would turn black in a JPEG
      context.fillRect(0, 0, width, height);
      context.drawImage(bitmap, 0, 0, width, height);
      return new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (blob) => {
            if (blob === null) reject(new Error('no jpeg'));
            else resolve(blob);
          },
          'image/jpeg',
          quality,
        );
      });
    },
    close: () => {
      bitmap.close();
    },
  };
};

export async function shrinkPhoto(file: Blob, decode: Decoder = browserDecoder): Promise<Blob> {
  let picture: Picture;
  try {
    picture = await decode(file);
  } catch {
    if (file.size <= MAX_UPLOAD_BYTES) return file;
    throw new Error('La foto pesa más de 5 MB.');
  }
  try {
    const { width, height } = fitWithin(picture.width, picture.height, LONG_SIDE);
    if (file.type === 'image/jpeg' && file.size <= TARGET_BYTES && width === picture.width) {
      return file; // already small: another JPEG pass would only blur it
    }
    let out = await picture.toJpeg(width, height, FIRST_QUALITY);
    for (const [quality, share] of SQUEEZE) {
      if (out.size <= TARGET_BYTES) break;
      out = await picture.toJpeg(Math.round(width * share), Math.round(height * share), quality);
    }
    return out;
  } finally {
    picture.close();
  }
}
