import { type ComponentType, lazy, type LazyExoticComponent, type ReactNode } from 'react';
import { ForbiddenScreen } from '../screens/StatusScreens';
import { usePermissions } from '../session/useSession';
import { visibleSections } from './access';
import type { ModuleDefinition } from './types';

/** A module's code could not be downloaded (no network, or a new version replaced the file). */
export class ModuleLoadError extends Error {
  constructor(cause: unknown) {
    super('A module could not be loaded.', { cause });
    this.name = 'ModuleLoadError';
  }
}

/**
 * The module's component, downloaded the first time it is shown. Call it once per module,
 * where the routes are declared, never while rendering.
 */
export function lazyModule(module: ModuleDefinition): LazyExoticComponent<ComponentType> {
  return lazy(() =>
    module.load().catch((error: unknown) => {
      throw new ModuleLoadError(error);
    }),
  );
}

/**
 * The door of a module: it opens for a person who may see at least one of its sections, and
 * says so plainly to anyone else (someone who typed the address, or whose role changed).
 */
export function ModuleRoute({
  module,
  children,
}: {
  module: ModuleDefinition;
  children: ReactNode;
}) {
  const permissions = usePermissions();
  if (visibleSections(module, permissions).length === 0) return <ForbiddenScreen />;
  return children;
}
