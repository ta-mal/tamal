import type { ReactNode } from 'react';
import { ModulePlaceholder } from '../ModulePlaceholder';
import type { ModuleScreenProps } from '../types';
import { useAdmin } from '../admin/AdminContext';
import { StockScreen } from './StockScreen';

/**
 * The business family (reports, inventory, purchasing, costs, finance, alerts). Its screens
 * open on the manager's side, given the signed-in account through `AdminContext`; the rest, and
 * a tablet (which has no account yet), still show their placeholder.
 */
export default function ErpModule(props: ModuleScreenProps) {
  const admin = useAdmin();
  const built: Record<string, ReactNode> = {};
  if (admin !== null && props.moduleId === 'inventory') {
    built.stock = <StockScreen admin={admin} />;
  }
  return <ModulePlaceholder {...props} built={built} />;
}
