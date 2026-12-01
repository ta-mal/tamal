import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  /** What to show instead of the part that broke. `reset` renders that part again. */
  fallback: (error: unknown, reset: () => void) => ReactNode;
  /** When this value changes (a new address, say) the boundary forgets the error. */
  resetKey?: unknown;
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: { value: unknown } | null;
}

/**
 * Catches an error thrown while rendering what is inside, so one broken screen does not take
 * the whole app with it. React only offers this as a class.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: { value: error } };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    // The one place errors of the interface are reported. Crash reporting hooks in here.
    console.error('A screen failed to render.', error, info.componentStack);
  }

  override componentDidUpdate(previous: ErrorBoundaryProps): void {
    if (this.state.error !== null && previous.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  override render(): ReactNode {
    if (this.state.error === null) return this.props.children;
    return this.props.fallback(this.state.error.value, () => {
      this.setState({ error: null });
    });
  }
}
