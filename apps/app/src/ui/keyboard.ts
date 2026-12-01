/**
 * The on-screen keyboard covers the bottom of the page without making the page shorter (iOS
 * always, Android in a browser). What is anchored to the bottom (a sheet, a toast) asks here
 * how much is covered, and stays above it.
 */

/**
 * How much of the bottom of the page the on-screen keyboard covers, in CSS pixels: what the
 * layout is tall, less what is still visible. A few pixels of difference are a browser bar
 * moving, not a keyboard; and zoomed in with two fingers, less of the page is visible too.
 */
export function keyboardInset(
  layoutHeight: number,
  visibleHeight: number,
  offsetTop: number,
  scale = 1,
): number {
  if (scale > 1.01) return 0;
  const covered = Math.round(layoutHeight - visibleHeight - offsetTop);
  return covered > 60 ? covered : 0;
}

/**
 * Calls `follow` with what the keyboard covers now, and again whenever that changes. Returns
 * how to stop. Does nothing in a browser without a visual viewport.
 */
export function followKeyboard(follow: (covered: number) => void): () => void {
  const viewport = window.visualViewport;
  if (!viewport) return () => undefined;
  const measure = () => {
    follow(keyboardInset(window.innerHeight, viewport.height, viewport.offsetTop, viewport.scale));
  };
  measure();
  viewport.addEventListener('resize', measure);
  viewport.addEventListener('scroll', measure);
  return () => {
    viewport.removeEventListener('resize', measure);
    viewport.removeEventListener('scroll', measure);
  };
}
