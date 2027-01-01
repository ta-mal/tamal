/** Whether the person asked their system for less motion: then nothing slides, it just is there. */
export const reducedMotion = (): boolean =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * What React is about to take away, as a picture that can still slide out: nobody can touch it, a
 * screen reader does not find it, and the page under it already works. Call it from the cleanup
 * of a layout effect, when the element is still in the page.
 */
export function pictureOf(element: HTMLElement): HTMLElement {
  // a div, never a second <dialog open>: the system Back looks for those
  const picture = document.createElement('div');
  picture.className = element.className;
  picture.inert = true;
  picture.ariaHidden = 'true';
  picture.append(...Array.from(element.childNodes, (each) => each.cloneNode(true)));
  // a copy starts scrolled to the top and with each select on its first option
  const originals = element.querySelectorAll('*');
  picture.querySelectorAll('*').forEach((copy, n) => {
    const original = originals[n];
    if (original === undefined) return;
    // a secret never travels in a copy; as many dots are seen
    if (copy instanceof HTMLInputElement && copy.type === 'password')
      copy.value = '•'.repeat(copy.value.length);
    if (copy instanceof HTMLSelectElement && original instanceof HTMLSelectElement)
      copy.selectedIndex = original.selectedIndex;
    const { scrollTop, scrollLeft } = original;
    if (scrollTop === 0 && scrollLeft === 0) return;
    requestAnimationFrame(() => {
      copy.scrollTop = scrollTop;
      copy.scrollLeft = scrollLeft;
    });
  });
  return picture;
}
