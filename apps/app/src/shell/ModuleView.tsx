import {
  Component,
  type ComponentType,
  lazy,
  type LazyExoticComponent,
  type ReactNode,
  Suspense,
} from 'react';
import type { Destination } from '../modules/access';
import type { ModuleDefinition, ModuleScreenProps } from '../modules/types';
import { S } from '../strings';
import { Spinner } from '../ui/Shell';

type Screen = LazyExoticComponent<ComponentType<ModuleScreenProps>>;

/** One lazy screen per family file, so React downloads each file once. */
const screens = new Map<ModuleDefinition['load'], Screen>();

function screenOf(module: ModuleDefinition): Screen {
  let screen = screens.get(module.load);
  if (screen === undefined) {
    screen = lazy(module.load);
    screens.set(module.load, screen);
  }
  return screen;
}

interface BoundaryProps {
  module: ModuleDefinition;
  headingLevel: 1 | 2;
  children: ReactNode;
}

/**
 * A module whose file did not arrive (no network, or a newer version replaced it) says so in
 * its own place; the navigation and the rest of the app keep working.
 */
class LoadBoundary extends Component<BoundaryProps, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(): void {
    // The next visit asks for the file again instead of reusing the failed download.
    screens.delete(this.props.module.load);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    const Title = this.props.headingLevel === 1 ? 'h1' : 'h2';
    return (
      <div className="module-error card" role="alert">
        <Title className="title">{S.shell.loadFailedTitle}</Title>
        <p>{S.shell.loadFailedBody}</p>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            window.location.reload();
          }}
        >
          {S.shell.reload}
        </button>
      </div>
    );
  }
}

interface ModuleViewProps {
  destination: Destination;
  headingLevel: 1 | 2;
  focus: boolean;
  section?: string | undefined;
  onSection?: ((id: string) => void) | undefined;
  toModule?: ModuleScreenProps['toModule'];
}

/** The screen of the place chosen in the navigation, downloaded the first time it opens. */
export function ModuleView({
  destination,
  headingLevel,
  focus,
  section,
  onSection,
  toModule,
}: ModuleViewProps) {
  const { module } = destination;
  const Screen = screenOf(module);
  return (
    <LoadBoundary key={destination.key} module={module} headingLevel={headingLevel}>
      <Suspense
        fallback={
          <div className="module-loading">
            <Spinner />
          </div>
        }
      >
        <Screen
          moduleId={module.id}
          sections={destination.sections}
          headingLevel={headingLevel}
          focus={focus}
          section={module.railSections ? section : undefined}
          onSection={module.railSections ? onSection : undefined}
          toModule={toModule}
        />
      </Suspense>
    </LoadBoundary>
  );
}
