import type { ReactNode } from 'react';

interface Props {
  title: string;
  lead: string;
  /** `error`: the centre tile turns wine (a pairing that failed). */
  tone?: 'primary' | 'error';
  children: ReactNode;
}

/**
 * A screen that says where the tablet stands and what to do next: the tile mark, a headline,
 * one sentence and the actions. Used for "not paired", "un-paired" and a pairing that failed.
 */
export function StatusPanel({ title, lead, tone = 'primary', children }: Props) {
  return (
    <section className="status stack" aria-labelledby="status-title">
      <QrTiles tone={tone} />
      <h1 id="status-title" className="display">
        {title}
      </h1>
      <p className="lead" role={tone === 'error' ? 'alert' : undefined}>
        {lead}
      </p>
      <div className="status-actions">{children}</div>
    </section>
  );
}

/** A QR finder pattern drawn as wall tiles: the one picture on these screens. */
function QrTiles({ tone }: { tone: 'primary' | 'error' }) {
  return (
    <div className={`qr-tiles qr-tiles-${tone}`} aria-hidden="true">
      {Array.from({ length: 49 }, (_, i) => {
        const r = Math.floor(i / 7);
        const c = i % 7;
        const ring = r === 0 || r === 6 || c === 0 || c === 6;
        const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        return <i key={i} className={ring || core ? 'on' : undefined} />;
      })}
    </div>
  );
}
