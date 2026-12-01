import type { ReactNode } from 'react';
import { es } from '../strings';
import { Button } from './Button';
import { Icon, type IconName } from './Icon';

interface StateProps {
  icon: IconName;
  title: string;
  /** One or two plain sentences: what this is and what the person can do next. */
  children?: ReactNode;
  /** The way forward, when there is one. */
  action?: ReactNode;
  tone?: 'neutral' | 'danger';
  /** h1 when the state is the whole screen, h2 inside a pane. */
  level?: 1 | 2;
}

/** A screen or a pane with nothing in it yet: says so, and offers the next step. */
export function EmptyState({
  icon,
  title,
  children,
  action,
  tone = 'neutral',
  level = 2,
}: StateProps) {
  const Heading = level === 1 ? 'h1' : 'h2';
  return (
    <div className={`state state-${tone}`}>
      <span className="state-icon">
        <Icon name={icon} />
      </span>
      <Heading>{title}</Heading>
      {children !== undefined && <p>{children}</p>}
      {action}
    </div>
  );
}

interface ErrorStateProps {
  title?: string;
  children?: ReactNode;
  /** Shown as "Intentar de nuevo". Leave out when trying again cannot help. */
  onRetry?: () => void;
  retryLabel?: string;
  level?: 1 | 2;
}

/** Something failed. Announced at once, with a way to try again. */
export function ErrorState({
  title = es.states.errorTitle,
  children = es.states.errorBody,
  onRetry,
  retryLabel = es.states.retry,
  level = 2,
}: ErrorStateProps) {
  return (
    <div role="alert" className="state-wrap">
      <EmptyState
        icon="alert"
        tone="danger"
        title={title}
        level={level}
        action={
          onRetry !== undefined && (
            <Button variant="primary" onClick={onRetry}>
              {retryLabel}
            </Button>
          )
        }
      >
        {children}
      </EmptyState>
    </div>
  );
}

/** Waiting for something. The words are for a screen reader; the eye gets the spinner. */
export function LoadingState({ label = es.common.loading }: { label?: string }) {
  return (
    <div className="state" role="status">
      <span className="spinner" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </div>
  );
}
