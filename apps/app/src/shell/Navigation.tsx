import { Fragment, useId, useRef } from 'react';
import { type Destination, groupDestinations } from '../modules/access';
import { S } from '../strings';
import { Icon } from '../ui/Icon';
import { fitToSlots, TAB_BAR_SLOTS } from './fit';
import { destinationLabel } from './useDestination';

interface NavigationProps {
  destinations: readonly Destination[];
  current: Destination | null;
  onGo: (key: string) => void;
  /** The rail's choice of section for the current place, and how to change it. */
  section?: string | undefined;
  onSection?: ((id: string) => void) | undefined;
  /** Alerts nobody has marked as seen: the number on "Alertas". */
  pendingAlerts?: number;
  /** TM-2108: places (`Destination.key`) that wear a dot: a dish of hers is ready on Mesas. */
  dotted?: ReadonlySet<string>;
}

/**
 * The app's navigation, twice: a rail on the forest shell from a tablet up, and a bar at the
 * bottom of a phone. Both are in the page and the stylesheet shows one, from the width of the
 * app (a container query), so turning a tablet or resizing a window never waits for
 * JavaScript. On the phone, what does not fit goes behind "Más".
 */
export function Navigation({
  destinations,
  current,
  onGo,
  section,
  onSection,
  pendingAlerts = 0,
  dotted,
}: NavigationProps) {
  const id = useId();
  const sheet = useRef<HTMLDialogElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  /** Set when a place was chosen in the sheet: the focus goes to that place, not back to "Más". */
  const chose = useRef(false);

  const bar = fitToSlots(destinations, TAB_BAR_SLOTS);
  const groups = groupDestinations(destinations);

  const count = (d: Destination) =>
    d.module.id === 'alerts' &&
    pendingAlerts > 0 && (
      <span className="nav-count">
        {pendingAlerts}
        <span className="sr-only"> {S.shell.pending}</span>
      </span>
    );
  const dot = (d: Destination) =>
    dotted?.has(d.key) === true && (
      // Out of the button's name ("Mesas"): the ready line already says it, as a status.
      <span className="nav-dot" data-testid="nav-ready-dot" aria-hidden="true" />
    );

  /** `parent`: its sections are listed under it, so only the section is the current page. */
  const item = (d: Destination, parent = false) => (
    <button
      type="button"
      className={parent && d.key === current?.key ? 'nav-item is-current' : 'nav-item'}
      data-module={d.module.id}
      aria-current={d.key === current?.key ? (parent ? 'true' : 'page') : undefined}
      onClick={() => {
        onGo(d.key);
      }}
    >
      <span className="nav-icon">
        <Icon name={d.icon} />
      </span>
      <span className="nav-label">{destinationLabel(d)}</span>
      {count(d)}
      {dot(d)}
    </button>
  );

  return (
    <>
      <nav className="rail" aria-label={S.shell.nav}>
        {groups.map(({ group, items }) => (
          <div key={group} className="rail-group">
            {groups.length > 1 && (
              <p className="rail-group-title" id={`${id}-${group}`}>
                {S.shell.groups[group]}
              </p>
            )}
            {/* A group, not a list: the screens beside it keep the page's lists their own. */}
            <div
              className="rail-items"
              {...(groups.length > 1 ? { role: 'group', 'aria-labelledby': `${id}-${group}` } : {})}
            >
              {items.map((d) => (
                <Fragment key={d.key}>
                  {item(d, !!(d.module.railSections && onSection))}
                  {d.key === current?.key && d.module.railSections && onSection && (
                    <div
                      className="rail-sub"
                      role="group"
                      aria-label={S.shell.sectionsOf(S.modules[d.module.id].label)}
                    >
                      {d.sections.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          className="nav-item nav-sub"
                          data-module={d.module.id}
                          aria-current={
                            s.id === (section ?? d.sections[0]?.id) ? 'page' : undefined
                          }
                          onClick={() => {
                            onSection(s.id);
                          }}
                        >
                          <span className="nav-label">
                            {S.modules[d.module.id].sections[s.id]?.label}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </Fragment>
              ))}
            </div>
          </div>
        ))}
      </nav>

      <nav className="tabbar" aria-label={S.shell.nav}>
        {bar.shown.map((d) => (
          <span key={d.key} className="tab-slot">
            {item(d)}
          </span>
        ))}
        {bar.overflow.length > 0 && (
          <span className="tab-slot">
            <button
              ref={moreButton}
              type="button"
              className={
                bar.overflow.some((d) => d.key === current?.key)
                  ? 'nav-item nav-more is-current'
                  : 'nav-item nav-more'
              }
              aria-haspopup="dialog"
              onClick={() => {
                chose.current = false;
                sheet.current?.showModal();
              }}
            >
              <span className="nav-icon">
                <Icon name="more" />
              </span>
              <span className="nav-label">{S.shell.more}</span>
            </button>
          </span>
        )}
      </nav>

      {bar.overflow.length > 0 && (
        <dialog
          ref={sheet}
          className="sheet"
          aria-labelledby={`${id}-more`}
          onClose={() => {
            if (!chose.current) moreButton.current?.focus();
          }}
        >
          <h2 id={`${id}-more`} className="sheet-title">
            {S.shell.moreTitle}
          </h2>
          <ul className="sheet-list">
            {bar.overflow.map((d) => (
              <li key={d.key}>
                <button
                  type="button"
                  className="sheet-item"
                  data-module={d.module.id}
                  aria-current={d.key === current?.key ? 'page' : undefined}
                  onClick={() => {
                    chose.current = true;
                    sheet.current?.close();
                    onGo(d.key);
                  }}
                >
                  <span className="nav-icon">
                    <Icon name={d.icon} />
                  </span>
                  <span className="sheet-text">
                    <b>{destinationLabel(d)}</b>
                    <small>{S.modules[d.module.id].description}</small>
                  </span>
                  {count(d)}
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="btn btn-outline btn-block"
            onClick={() => {
              sheet.current?.close();
            }}
          >
            {S.shell.close}
          </button>
        </dialog>
      )}
    </>
  );
}
