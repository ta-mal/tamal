import { type CheckPayLink, isApiError } from '@tamal/api-client';

/** The one call: the app's client, with the tablet's device token (like `RefundCall`). */
export type PayLinkCall = (
  name: 'createCheckPayLink',
  args: { path: { orderId: string; checkId: string } },
) => Promise<CheckPayLink>;

/** What the pre-check does with the server's answer (#905). */
export type PayLinkAnswer =
  /** Print this link as the QR. */
  | { kind: 'link'; url: string }
  /** The server says nothing can be paid by QR here (off, or nothing due): print as always. */
  | { kind: 'none' }
  /** No answer (offline, slow, order not on the server yet): print without the QR and say so. */
  | { kind: 'unavailable' };

/** How long a pre-check waits for the server: a dead network must not hold the printer. */
export const PAY_LINK_WAIT_MS = 4000;
/** The contract's link: the product's page and a 22-character token (128 bits, base64url). */
const LINK = /^https:\/\/tamal\.app\/p#[A-Za-z0-9_-]{21}[AQgw]$/;

/**
 * Asks the server for the one-time pay link of a check, as the pre-check prints. The tablet
 * names the order and the check and nothing else: the amount is the server's. The link is
 * never saved on the tablet: it goes from this answer into the one ticket. Never throws.
 */
export async function requestPayLink(
  call: PayLinkCall,
  orderId: string,
  checkId: string,
  waitMs: number = PAY_LINK_WAIT_MS,
): Promise<PayLinkAnswer> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => {
      resolve('late');
    }, waitMs);
  });
  try {
    const answer = await Promise.race([
      call('createCheckPayLink', { path: { orderId, checkId } }),
      late,
    ]);
    if (answer === 'late') return { kind: 'unavailable' };
    // The server's own page only: a link anywhere else is never printed as a QR.
    // The whole format, so a bad answer can never make the QR encoder refuse the pre-check.
    return LINK.test(answer.url) ? { kind: 'link', url: answer.url } : { kind: 'unavailable' };
  } catch (error) {
    return isApiError(error) && error.status === 409 ? { kind: 'none' } : { kind: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}
