import type { Permission } from '@tamal/api-client';
import type { ComponentType } from 'react';
import type { IconName } from '../ui/Icon';

/**
 * A module is one area of the app (the POS, inventory, finance), loaded only when someone
 * opens it. It is made of sections: each one is a screen, or a small group of screens, that
 * needs a permission of the contract.
 *
 * A person sees a section when they hold ONE of its permissions, and a module when they see
 * at least one of its sections. Nothing else decides what appears.
 */

/** The three families of the product (docs/tamal/01-architecture.md, T2). */
export type ModuleGroup = 'pos' | 'erp' | 'admin';

export type ModuleId =
  | 'pos'
  | 'reports'
  | 'inventory'
  | 'costing'
  | 'finance'
  | 'alerts'
  | 'catalog'
  | 'floor'
  | 'stations'
  | 'staff'
  | 'devices'
  | 'settings'
  | 'printers'
  | 'kitchen'
  | 'today';

export interface SectionDefinition {
  /** Unique inside its module. Also the key of its texts in `strings.ts`. */
  id: string;
  /** Holding any one of these shows the section. Permissions of the contract, never copied. */
  anyOf: readonly Permission[];
  icon: IconName;
}

/** What a module's screen is given: the sections this person may open, and how to title it. */
export interface ModuleScreenProps {
  moduleId: ModuleId;
  /** One section for a POS entry; every section the person may open for a module entry. */
  sections: readonly SectionDefinition[];
  /** 1 when the screen is the page's main content; 2 under a tablet's greeting. */
  headingLevel: 1 | 2;
  /** True when the person just chose this place: the keyboard moves to its title. */
  focus: boolean;
  /** The section on screen; undefined until the person chooses one: the first. */
  section?: string | undefined;
  onSection?: ((id: string) => void) | undefined;
  /** Goes to another module of the navigation; undefined when this person cannot open it. */
  toModule?: ((id: ModuleId) => (() => void) | undefined) | undefined;
}

export interface ModuleDefinition {
  id: ModuleId;
  group: ModuleGroup;
  icon: IconName;
  /**
   * What the navigation shows for this module:
   * - 'module': one entry; its sections are a list inside the module (the ERP areas).
   * - 'sections': one entry per section, because each is a place people jump to all day
   *   (the POS: tables, cash).
   */
  navigation: 'module' | 'sections';
  /** In "Más" (`true`), or only where a phone's bar has no room for it (`'phone'`). */
  more?: true | 'phone';
  sections: readonly SectionDefinition[];
  /** Its code, in its family's own file (pos, erp, admin), downloaded when first opened. */
  load: () => Promise<{ default: ComponentType<ModuleScreenProps> }>;
}
