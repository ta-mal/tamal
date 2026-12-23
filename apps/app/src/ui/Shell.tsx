import type { ReactNode } from 'react';

interface ShellProps {
  /** Who or where, on the right of the forest bar. */
  context?: { strong: string; rest?: string } | undefined;
  /** The branch on screen, beside the brand. */
  branch?: string | undefined;
  /** Extra controls in the bar (a lock button, sign out). */
  actions?: ReactNode;
  center?: boolean;
  /**
   * The app's navigation (`shell/Navigation.tsx`): with it, the shell becomes the frame, a
   * rail beside the panel from a tablet up and a bar under it on a phone.
   */
  nav?: ReactNode;
  /** A paired POS device (D26): the rail is icons, 76 px, at every width; names sit under them. */
  posDevice?: boolean;
  children: ReactNode;
}

/** The forest shell with the glazed panel inside it (DESIGN.md, three layers). */
export function Shell({
  context,
  branch,
  actions,
  center = false,
  nav,
  posDevice = false,
  children,
}: ShellProps) {
  const panel = <main className={center ? 'panel panel-center' : 'panel'}>{children}</main>;
  const frame = posDevice ? 'shell shell-framed shell-pos' : 'shell shell-framed';
  return (
    <div className={nav === undefined ? 'shell' : frame}>
      <header className="shell-bar">
        <span className="brand">
          <span className="brand-mark" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
          Tamal
        </span>
        {branch !== undefined && <span className="shell-branch">{branch}</span>}
        {context !== undefined && (
          <span className="shell-context">
            <strong>{context.strong}</strong>
            {context.rest}
          </span>
        )}
        {actions}
      </header>
      {nav === undefined ? (
        panel
      ) : (
        <div className="frame">
          {nav}
          {panel}
        </div>
      )}
    </div>
  );
}

export function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}
