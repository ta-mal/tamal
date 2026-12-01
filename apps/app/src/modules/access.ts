import { hasPermission, type Permission } from '@tamal/api-client';
import { MODULES } from './registry';
import type { ModuleDefinition, ModuleGroup, ModuleId, SectionDefinition } from './types';
import type { IconName } from '../ui/Icon';

/**
 * What a person sees, worked out from the permissions the API gave them (`Me.permissions`,
 * or `PosStaff.permissions` on a paired device). Pure functions: the navigation, the routes
 * and the tests all ask here, so they cannot disagree.
 *
 * This only decides what the app shows. The API checks every call again.
 */

/** Holding any one of `anyOf` is enough. */
export function holdsAny(held: readonly Permission[], anyOf: readonly Permission[]): boolean {
  return anyOf.some((permission) => hasPermission(held, permission));
}

export function visibleSections(
  module: ModuleDefinition,
  held: readonly Permission[],
): SectionDefinition[] {
  return module.sections.filter((section) => holdsAny(held, section.anyOf));
}

/** A module appears when at least one of its sections does. */
export function visibleModules(
  held: readonly Permission[],
  modules: readonly ModuleDefinition[] = MODULES,
): ModuleDefinition[] {
  return modules.filter((module) => visibleSections(module, held).length > 0);
}

export function modulePath(module: ModuleDefinition): string {
  return `/${module.path}`;
}

export function sectionPath(module: ModuleDefinition, section: SectionDefinition): string {
  return `/${module.path}/${section.path}`;
}

/** One entry of the navigation: a module, or one section of a module that shows its sections. */
export interface Destination {
  /** Unique: `inventory`, or `pos.floor`. */
  key: string;
  moduleId: ModuleId;
  /** Set when the entry is one section of its module. */
  sectionId: string | null;
  group: ModuleGroup;
  icon: IconName;
  path: string;
}

/** The navigation of a person, in order. */
export function destinationsFor(
  held: readonly Permission[],
  modules: readonly ModuleDefinition[] = MODULES,
): Destination[] {
  return visibleModules(held, modules).flatMap((module): Destination[] => {
    if (module.navigation === 'module') {
      return [
        {
          key: module.id,
          moduleId: module.id,
          sectionId: null,
          group: module.group,
          icon: module.icon,
          path: modulePath(module),
        },
      ];
    }
    return visibleSections(module, held).map((section) => ({
      key: `${module.id}.${section.id}`,
      moduleId: module.id,
      sectionId: section.id,
      group: module.group,
      icon: section.icon,
      path: sectionPath(module, section),
    }));
  });
}

/**
 * Where the app opens for this person: the first entry of their navigation. The POS comes
 * first in the registry, so anyone who sells starts in the POS (T2: "POS mode").
 */
export function homePath(held: readonly Permission[]): string | null {
  return destinationsFor(held)[0]?.path ?? null;
}
