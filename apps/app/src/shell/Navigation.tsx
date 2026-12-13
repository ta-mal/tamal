import { Fragment, useId, useRef } from 'react';
import type { Destination } from '../modules/access';
import type { ModuleGroup } from '../modules/types';
import { S } from '../strings';
import { Icon } from '../ui/Icon';
import { fitToSlots, TAB_BAR_SLOTS } from './fit';
import { destinationLabel } from './useDestination';

interface NavigationProps {
  destinations: readonly Destination[];
  current: Destination | null;
  onGo: (key: string) => void;
}

const GROUP_ORDER: readonly ModuleGroup[] = ['pos', 'erp', 'admin'];

/**
 * The app's navigation, twice: a rail on the cobalt shell from a tablet up, and a bar at the
 * bottom of a phone. Both are in the page and the stylesheet shows one, from the width of the
 * app (a container query), so turning a tablet or resizing a window never waits for
 * JavaScript. On the phone, what does not fit goes behind "Más".
 */
export function Navigation({ destinations, current, onGo }: NavigationProps) {
  const id = useId();
  const sheet = useRef<HTMLDialogElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  /** Set when a place was chosen in the sheet: the focus goes to that place, not back to "Más". */
  const chose = useRef(false);

  const bar = fitToSlots(destinations, TAB_BAR_SLOTS);
  const groups = GROUP_ORDER.map((group) => ({
    group,
    items: destinations.filter((d) => d.group === group),
  })).filter(({ items }) => items.length > 0);

  const item = (d: Destination) => (
    <button
      type="button"
      className="nav-item"
      data-module={d.module.id}
      aria-current={d.key === current?.key ? 'page' : undefined}
      onClick={() => {
        onGo(d.key);
      }}
    >
      <span className="nav-icon">
        <Icon name={d.icon} />
      </span>
      <span className="nav-label">{destinationLabel(d)}</span>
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
              {...(groups.length > 1
                ? { role: 'group', 'aria-labelledby': `${id}-${group}` }
                : {})}
            >
              {items.map((d) => (
                <Fragment key={d.key}>{item(d)}</Fragment>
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
