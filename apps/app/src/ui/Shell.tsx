import type { ReactNode } from 'react';

interface ShellProps {
  /** Who or where, on the right of the cobalt bar. */
  context?: { strong: string; rest?: string } | undefined;
  /** Extra controls in the bar (a lock button, sign out). */
  actions?: ReactNode;
  center?: boolean;
  children: ReactNode;
}

/** The cobalt shell with the glazed panel inside it (DESIGN.md, three layers). */
export function Shell({ context, actions, center = false, children }: ShellProps) {
  return (
    <div className="shell">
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
        {context !== undefined && (
          <span className="shell-context">
            <strong>{context.strong}</strong>
            {context.rest}
          </span>
        )}
        {actions}
      </header>
      <main className={center ? 'panel panel-center' : 'panel'}>{children}</main>
    </div>
  );
}

export function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}
