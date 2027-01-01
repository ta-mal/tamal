import { useState } from 'react';
import type { ApiClient } from '@tamal/api-client';
import { S } from '../../strings';
import { SlideTabs } from '../../ui/SlideTabs';
import { CategoriesAdmin } from './CategoriesAdmin';
import { MenuEditor } from './MenuEditor';
import { ModifierEditor } from './ModifierEditor';

const TABS = [
  { value: 'dishes', label: S.menu.tabDishes },
  { value: 'groups', label: S.menu.tabGroups },
  { value: 'categories', label: S.menu.tabCategories },
] as const;

/** The menu section (#158): the dishes, their modifier groups and the categories, one screen each. */
export function MenuScreen({ api, onExpired }: { api: ApiClient; onExpired: () => void }) {
  const [tab, setTab] = useState<(typeof TABS)[number]['value']>('dishes');
  return (
    <div className="stack">
      <SlideTabs look="line" label={S.menu.tabsLabel} options={TABS} value={tab} onChange={setTab}>
        {tab === 'dishes' ? (
          <MenuEditor api={api} onExpired={onExpired} />
        ) : tab === 'groups' ? (
          <ModifierEditor api={api} onExpired={onExpired} />
        ) : (
          <CategoriesAdmin api={api} onExpired={onExpired} />
        )}
      </SlideTabs>
    </div>
  );
}
