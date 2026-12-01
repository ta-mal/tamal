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
  | 'purchasing'
  | 'costing'
  | 'finance'
  | 'alerts'
  | 'catalog'
  | 'staff'
  | 'devices'
  | 'settings';

export interface SectionDefinition {
  /** Unique inside its module. Also the key of its texts in `strings.ts`. */
  id: string;
  /** The last part of its address: `/inventario/conteos`. People see it: Spanish, no accents. */
  path: string;
  /** Holding any one of these shows the section. Permissions of the contract, never copied. */
  anyOf: readonly Permission[];
  icon: IconName;
}

export interface ModuleDefinition {
  id: ModuleId;
  group: ModuleGroup;
  /** The first part of its address: `/inventario`. */
  path: string;
  icon: IconName;
  /**
   * What the navigation shows for this module:
   * - 'module': one entry; its sections are a list inside the module (the ERP areas).
   * - 'sections': one entry per section, because each is a place people jump to all day
   *   (the POS: tables, cash).
   */
  navigation: 'module' | 'sections';
  sections: readonly SectionDefinition[];
  /** Its code, in its own file, downloaded when the module is first opened. */
  load: () => Promise<{ default: ComponentType }>;
}
