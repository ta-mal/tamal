import type { ReactNode } from 'react';
import { ModulePlaceholder } from '../ModulePlaceholder';
import type { ModuleScreenProps } from '../types';
import { useAdmin } from '../admin/AdminContext';
import { DishCosting } from './costing/DishCosting';
import { StockScreen } from './StockScreen';

/**
 * The business family (reports, inventory, purchasing, costs, finance, alerts). The screens
 * that exist are listed by module and section; the rest still show their placeholder. The
 * screens need the signed-in account's API client (`AdminContext`), so a tablet shows only
 * placeholders.
 */
export default function ErpModule(props: ModuleScreenProps) {
  const admin = useAdmin();
  const built: Record<string, ReactNode> = {};
  if (admin !== null) {
    if (props.moduleId === 'costing') built.dishes = <DishCosting admin={admin} />;
    if (props.moduleId === 'inventory') built.stock = <StockScreen admin={admin} />;
  }
  return <ModulePlaceholder {...props} built={built} />;
}
