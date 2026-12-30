import type { TabletStatusList } from '@tamal/api-client';
import { useEffect, useState } from 'react';
import { attentionFirst, TABLETS_EVERY_MS, tabletRow, tabletsSummary } from '../local/tablets';
import { TABLETS_ES as T } from './tabletsStrings';
import './tablets.css';

/** Where the panel reads the location's tablets: the PIN session's `getLocationTablets`. */
export interface TabletsSource {
  load: () => Promise<TabletStatusList>;
}

interface Shown {
  list: TabletStatusList | null;
  failed: boolean;
}

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString('es-MX', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

/**
 * #1927 (proposed, recommended default "tablets-al-dia"; waiter loop r77; design 08 "Al día":
 * nothing to do, now for every tablet): a manager taps the sync chip and sees, over the screen
 * like the offline chip's explanation, one line for the whole location ("Todas las tablets al
 * día", "1 tablet sin subir ventas") and one row per paired tablet: its name, "Al día" or "Sin
 * conexión desde 18:40", and "2 sin subir" when its last report held sales. All from the server,
 * asked when it opens and every 15 s while it stays open. A failed ask keeps the last answer and
 * says so.
 */
export function TabletsPanel({ source }: { source: TabletsSource }) {
  const [shown, setShown] = useState<Shown>({ list: null, failed: false });
  useEffect(() => {
    let stopped = false;
    const ask = () => {
      source.load().then(
        (list) => {
          if (!stopped) setShown({ list, failed: false });
        },
        () => {
          if (!stopped) setShown((before) => ({ ...before, failed: true }));
        },
      );
    };
    ask();
    const every = window.setInterval(ask, TABLETS_EVERY_MS);
    return () => {
      stopped = true;
      window.clearInterval(every);
    };
  }, [source]);

  const { list, failed } = shown;
  if (list === null) {
    return (
      <section
        className="sync-explain tablets-panel"
        aria-label={T.title}
        aria-live="off"
        data-testid="tablets"
      >
        <p className="tablets-note" role={failed ? 'alert' : undefined}>
          {failed ? T.failed : T.loading}
        </p>
      </section>
    );
  }
  const summary = tabletsSummary(list.items);
  return (
    // inside the chip's status region: not read aloud again at every refresh
    <section
      className="sync-explain tablets-panel"
      aria-label={T.title}
      aria-live="off"
      data-testid="tablets"
    >
      <p
        className={`tablets-summary ${summary.ok ? 'is-ok' : 'is-warn'}`}
        data-testid="tablets-summary"
      >
        {summary.text}
      </p>
      <ul className="tablets-list">
        {attentionFirst(list.items).map((t, i) => {
          const row = tabletRow(t, list.server_time);
          return (
            <li
              key={`${t.name}-${String(i)}`}
              className={`tablets-row ${row.ok ? 'is-ok' : 'is-warn'}`}
              data-testid="tablets-row"
            >
              <span className="tablets-name">{row.name}</span>
              <span className="tablets-state">{row.state}</span>
              {row.unsent !== null && (
                <span className="chip chip-warn tablets-unsent">{row.unsent}</span>
              )}
            </li>
          );
        })}
      </ul>
      <p className="tablets-note" role={failed ? 'alert' : undefined}>
        {failed ? T.failed : T.updated(clock(list.server_time))}
      </p>
    </section>
  );
}
