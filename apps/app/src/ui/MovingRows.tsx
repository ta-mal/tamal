import { Component, createRef, type ReactNode } from 'react';
import './category.css';
import { reducedMotion } from './leaving';

interface Props {
  /** What the rows are made from: they move when it is another one, not on any other render. */
  of: unknown;
  /** The rows that move carry `data-row`, a name of their own. */
  children: ReactNode;
}
type Places = Map<string, { row: HTMLElement; top: number; height: number }>;

const MOVE = { duration: 250, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' }; // --ease-slide
const LEAVE = { duration: 130, easing: 'ease-out', fill: 'forwards' } as const;

/**
 * Rows that change with a filter: the ones that go fade where they were and the others move to
 * their new place, from wherever they are now if another filter comes halfway. A class, because
 * only `getSnapshotBeforeUpdate` sees the page just before React changes it.
 */
export class MovingRows extends Component<Props> {
  private box = createRef<HTMLDivElement>();

  private places(): Places {
    const from = this.box.current?.getBoundingClientRect().top ?? 0;
    const places: Places = new Map();
    this.box.current?.querySelectorAll<HTMLElement>('[data-row]').forEach((row) => {
      const { top, height } = row.getBoundingClientRect();
      places.set(row.dataset.row ?? '', { row, top: top - from, height });
    });
    return places;
  }

  override getSnapshotBeforeUpdate(before: Props): Places | null {
    if (before.of === this.props.of) return null;
    this.box.current?.querySelectorAll('.moving-rows-out').forEach((each) => {
      each.remove();
    });
    return reducedMotion() ? null : this.places();
  }

  override componentDidUpdate(_props: Props, _state: unknown, before: Places | null): void {
    const box = this.box.current;
    if (before === null || box === null) return;
    before.forEach(({ row }) => {
      row.getAnimations().forEach((each) => {
        each.cancel();
      });
    });
    const after = this.places();
    const top = box.getBoundingClientRect().top;
    const seen = (at: number, height: number) =>
      top + at + height > 0 && top + at < window.innerHeight;
    after.forEach(({ row, top: to, height }, name) => {
      const from = before.get(name)?.top;
      if (from === undefined) {
        if (seen(to, height)) row.animate({ opacity: [0, 1] }, MOVE);
      } else if (Math.abs(from - to) >= 1 && (seen(from, height) || seen(to, height)))
        row.animate({ transform: [`translateY(${String(from - to)}px)`, 'none'] }, MOVE);
    });
    before.forEach(({ row, top: at, height }, name) => {
      if (after.has(name) || !seen(at, height)) return;
      const picture = row.cloneNode(true) as HTMLElement;
      delete picture.dataset.row;
      picture.classList.add('moving-rows-out');
      picture.inert = true;
      picture.ariaHidden = 'true';
      picture.style.top = `${String(at)}px`;
      box.append(picture);
      void picture.animate({ opacity: [1, 0] }, LEAVE).finished.then(
        () => {
          picture.remove();
        },
        () => undefined,
      );
    });
  }

  override render() {
    return (
      <div ref={this.box} className="moving-rows">
        {this.props.children}
      </div>
    );
  }
}
