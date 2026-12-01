import { useId, useState } from 'react';
import { NavLink, useLocation } from 'react-router';
import type { Destination } from '../modules/access';
import type { ModuleGroup } from '../modules/types';
import type { SessionUser } from '../session/types';
import { es } from '../strings';
import { Icon } from '../ui/Icon';
import { Sheet } from '../ui/Sheet';
import { AccountMenu } from './AccountMenu';
import { fitToSlots, RAIL_SLOTS, TAB_BAR_SLOTS } from './fit';
import { destinationLabel } from './labels';

interface NavigationProps {
  destinations: readonly Destination[];
  user: SessionUser;
}

const GROUP_ORDER: readonly ModuleGroup[] = ['pos', 'erp', 'admin'];

function isCurrent(pathname: string, destination: Destination): boolean {
  return pathname === destination.path || pathname.startsWith(`${destination.path}/`);
}

function Avatar({ name }: { name: string }) {
  return (
    <span className="avatar" aria-hidden="true">
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

function DestinationLink({ destination }: { destination: Destination }) {
  // NavLink marks the entry of the current screen with aria-current="page".
  return (
    <NavLink to={destination.path} className="nav-item">
      <Icon name={destination.icon} />
      <span className="nav-label">{destinationLabel(destination)}</span>
    </NavLink>
  );
}

/**
 * The app's navigation, twice: a bar at the bottom for a phone and a rail at the side from a
 * tablet up. Both are in the page and the stylesheet shows one, from the width of the app, so
 * turning a tablet or resizing a window never waits for JavaScript and never jumps.
 *
 * What does not fit goes behind "Más". The account is always the last entry.
 */
export function Navigation({ destinations, user }: NavigationProps) {
  const { pathname } = useLocation();
  const [open, setOpen] = useState<'more' | 'account' | null>(null);
  const groupLabelId = useId();

  const bar = fitToSlots(destinations, TAB_BAR_SLOTS);
  const rail = fitToSlots(destinations, RAIL_SLOTS);
  const groups = GROUP_ORDER.map((group) => ({
    group,
    items: destinations.filter((destination) => destination.group === group),
  })).filter(({ items }) => items.length > 0);
  // The sheet lists what the narrowest bar hides; on the rail some of it is also in view.
  const behindMore = bar.overflow;
  const firstName = user.name.split(' ')[0] ?? user.name;
  const place = [user.tenant.name, user.location?.name].filter(Boolean).join(' · ');

  const close = () => {
    setOpen(null);
  };

  const moreButton = (hidden: readonly Destination[]) => (
    <button
      type="button"
      className={
        hidden.some((d) => isCurrent(pathname, d))
          ? 'nav-item nav-more is-current'
          : 'nav-item nav-more'
      }
      aria-haspopup="dialog"
      onClick={() => {
        setOpen('more');
      }}
    >
      <Icon name="more" />
      <span className="nav-label">{es.nav.more}</span>
    </button>
  );

  const accountButton = (
    <button
      type="button"
      className="nav-item nav-account"
      aria-haspopup="dialog"
      onClick={() => {
        setOpen('account');
      }}
    >
      <Avatar name={user.name} />
      <span className="nav-label">
        {/* The name alone does not say what the button opens. */}
        <span className="sr-only">{es.nav.accountOf} </span>
        {firstName}
      </span>
    </button>
  );

  return (
    <>
      <nav className="rail" aria-label={es.nav.label}>
        <div className="rail-brand">
          <span className="mark" aria-hidden="true">
            t
          </span>
          <span className="rail-brand-name">
            {es.appName.toLowerCase()}
            <small>{place}</small>
          </span>
        </div>
        <div className="rail-scroll">
          {groups.map(({ group, items }) => {
            const hidden = items.every((d) => !rail.shown.includes(d));
            return (
              <div key={group} className={hidden ? 'rail-group rail-extra' : 'rail-group'}>
                {groups.length > 1 && (
                  <p className="rail-group-title" id={`${groupLabelId}-${group}`}>
                    {es.groups[group]}
                  </p>
                )}
                <ul
                  {...(groups.length > 1 ? { 'aria-labelledby': `${groupLabelId}-${group}` } : {})}
                >
                  {items.map((destination) => (
                    <li
                      key={destination.key}
                      className={rail.shown.includes(destination) ? undefined : 'rail-extra'}
                    >
                      <DestinationLink destination={destination} />
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
          {rail.overflow.length > 0 && <div className="rail-more">{moreButton(rail.overflow)}</div>}
        </div>
        {accountButton}
      </nav>

      <nav className="tabbar" aria-label={es.nav.label}>
        {bar.shown.map((destination) => (
          <DestinationLink key={destination.key} destination={destination} />
        ))}
        {bar.overflow.length > 0 && moreButton(bar.overflow)}
        {accountButton}
      </nav>

      <Sheet open={open === 'more'} onClose={close} title={es.nav.moreTitle}>
        <ul className="row-list">
          {behindMore.map((destination) => (
            <li
              key={destination.key}
              // On the rail the first of these are already in view: listing them twice is noise.
              className={rail.shown.includes(destination) ? 'only-phone' : undefined}
            >
              <NavLink to={destination.path} className="row-link" onClick={close}>
                <span className="row-icon">
                  <Icon name={destination.icon} />
                </span>
                <span className="row-text">
                  <b>{destinationLabel(destination)}</b>
                  <small>{es.modules[destination.moduleId].description}</small>
                </span>
                <Icon name="chevron" className="row-chevron" />
              </NavLink>
            </li>
          ))}
        </ul>
      </Sheet>

      <AccountMenu open={open === 'account'} onClose={close} user={user} />
    </>
  );
}
