import { type ReactNode, useEffect } from 'react';
import { Link } from 'react-router';
import { es } from '../strings';
import { Icon } from '../ui/Icon';
import { OnlineDot } from './ConnectionBanner';
import { OutboxChip } from './OutboxStatus';

/** Sets the name of the tab or window, which is also what the frame announces after a navigation. */
export function useDocumentTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} · ${es.appName}`;
  }, [title]);
}

interface ScreenHeaderProps {
  /** The name of the screen. The screen's only h1. */
  title: string;
  /**
   * The title where a list pane sits beside the screen (tablet and up): there the list says
   * which item this is, so the bar names the whole area instead. Defaults to `title`.
   */
  wideTitle?: string;
  subtitle?: string;
  /** Phone only, where one pane is on screen and this is the way back to the list. */
  back?: { to: string; label: string };
  /** Buttons at the right end. */
  actions?: ReactNode;
}

/** The bar at the top of every screen inside the frame. */
export function ScreenHeader({ title, wideTitle, subtitle, back, actions }: ScreenHeaderProps) {
  useDocumentTitle(
    wideTitle === undefined || wideTitle === title ? title : `${title} · ${wideTitle}`,
  );
  return (
    <header className="topbar">
      {back !== undefined && (
        <Link to={back.to} className="icon-btn only-phone topbar-back" aria-label={back.label}>
          <Icon name="back" />
        </Link>
      )}
      <div className="topbar-title">
        {wideTitle === undefined || wideTitle === title ? (
          <h1>{title}</h1>
        ) : (
          // Two texts, one shown: the stylesheet picks by the width of the app.
          <h1>
            <span className="only-phone">{title}</span>
            <span className="from-tablet">{wideTitle}</span>
          </h1>
        )}
        {subtitle !== undefined && <small>{subtitle}</small>}
      </div>
      <div className="topbar-actions">
        <OnlineDot />
        {/* What this device still has to send, on every screen of a device that sells (#143). */}
        <OutboxChip />
        {actions}
      </div>
    </header>
  );
}
