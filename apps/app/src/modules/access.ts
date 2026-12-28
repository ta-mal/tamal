import { hasPermission, type Permission } from '@tamal/api-client';
import type { IconName } from '../ui/Icon';
import { MODULES } from './registry';
import type { ModuleDefinition, ModuleGroup, SectionDefinition } from './types';

/**
 * What a person sees, worked out from the permissions the API gave their session
 * (`Me.permissions` of `GET /v1/me`). Pure functions: the navigation and the tests both ask
 * here, so they cannot disagree.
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

const GROUP_ORDER: readonly ModuleGroup[] = ['pos', 'erp', 'admin'];

/** One entry of the navigation: a module, or one section of a module that shows its sections. */
export interface Destination {
  /** Unique: `inventory`, or `pos.floor`. */
  key: string;
  module: ModuleDefinition;
  /** What the entry opens: its one section, or every section of the module the person sees. */
  sections: readonly SectionDefinition[];
  group: ModuleGroup;
  icon: IconName;
}

/** The navigation of a person, in order. The POS comes first, so whoever sells starts there. */
export function destinationsFor(
  held: readonly Permission[],
  modules: readonly ModuleDefinition[] = MODULES,
): Destination[] {
  return visibleModules(held, modules).flatMap((module): Destination[] => {
    const sections = visibleSections(module, held);
    if (module.navigation === 'module') {
      return [{ key: module.id, module, sections, group: module.group, icon: module.icon }];
    }
    return sections.map((section) => ({
      key: `${module.id}.${section.id}`,
      module,
      sections: [section],
      group: module.group,
      icon: section.icon,
    }));
  });
}

/**
 * Where a person lands after their PIN (TM-1441): the first place of the POS they hold, so a cook
 * (Cocina, then the stock screens) starts on Cocina with no tap. Undefined with no POS place.
 */
export function landingFor(destinations: readonly Destination[]): string | undefined {
  return destinations.find((d) => d.group === 'pos')?.key;
}

/** The rail's groups: the families in the registry's order, each with its entries; an empty one is left out. */
export function groupDestinations(
  destinations: readonly Destination[],
  order: readonly ModuleGroup[] = GROUP_ORDER,
): { group: ModuleGroup; items: Destination[] }[] {
  return order
    .map((group) => ({ group, items: destinations.filter((d) => d.group === group) }))
    .filter(({ items }) => items.length > 0);
}

const POS_PERMISSIONS: ReadonlySet<Permission> = new Set(
  MODULES.filter((module) => module.group === 'pos').flatMap((module) =>
    module.sections.flatMap((section) => section.anyOf),
  ),
);

/**
 * On a tablet, before `GET /v1/me` has answered for this PIN (or with no network): only what
 * opens the POS, from the staff list the tablet keeps. The POS works without the server; the
 * rest of the app needs it, and a PIN session holds less than the role (the server decides
 * what), so nothing outside the POS shows until the server says so.
 */
export function posOnly(held: readonly Permission[]): Permission[] {
  return held.filter((permission) => POS_PERMISSIONS.has(permission));
}

/** The places of the POS family that read through the PIN session's token (Ventas de hoy). */
const TOKEN_MODULES: ReadonlySet<string> = new Set(['today']);

/**
 * #1798: while the PIN session has no token because the tablet's clock is off, the places that
 * need one leave the rail (the rest of the app is not there before `GET /v1/me` answers anyway).
 */
export function withoutTokenPlaces(destinations: readonly Destination[]): Destination[] {
  return destinations.filter((d) => d.group === 'pos' && !TOKEN_MODULES.has(d.module.id));
}
