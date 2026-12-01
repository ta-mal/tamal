import type { Destination } from '../modules/access';
import type { ModuleDefinition, SectionDefinition } from '../modules/types';
import { es } from '../strings';

/** The texts of a module and of its sections. A section without text is a bug the tests catch. */

export function moduleLabel(module: Pick<ModuleDefinition, 'id'>): string {
  return es.modules[module.id].label;
}

export function sectionText(
  module: Pick<ModuleDefinition, 'id'>,
  section: Pick<SectionDefinition, 'id'>,
): { label: string; description: string } {
  return es.modules[module.id].sections[section.id] ?? { label: section.id, description: '' };
}

/** What the navigation calls an entry: the section's name, or the module's. */
export function destinationLabel(destination: Destination): string {
  const module = { id: destination.moduleId };
  return destination.sectionId === null
    ? moduleLabel(module)
    : sectionText(module, { id: destination.sectionId }).label;
}
