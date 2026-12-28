import { useState } from 'react';
import type { ApiClient } from '@tamal/api-client';
import { S } from '../../strings';
import { CategoriesAdmin } from './CategoriesAdmin';
import { MenuEditor } from './MenuEditor';
import { ModifierEditor } from './ModifierEditor';

type Tab = 'dishes' | 'groups' | 'categories';

/** The menu section (#158): the dishes, their modifier groups and the categories, one screen each. */
export function MenuScreen({ api, onExpired }: { api: ApiClient; onExpired: () => void }) {
  const [tab, setTab] = useState<Tab>('dishes');
  const tabs: [Tab, string][] = [
    ['dishes', S.menu.tabDishes],
    ['groups', S.menu.tabGroups],
    ['categories', S.menu.tabCategories],
  ];
  return (
    <div className="stack">
      <div className="menu-tabs" role="group" aria-label={S.menu.tabsLabel}>
        {tabs.map(([id, label]) => (
          <button
            key={id}
            type="button"
            className="menu-tab"
            aria-pressed={tab === id}
            onClick={() => {
              setTab(id);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'dishes' && <MenuEditor api={api} onExpired={onExpired} />}
      {tab === 'groups' && <ModifierEditor api={api} onExpired={onExpired} />}
      {tab === 'categories' && <CategoriesAdmin api={api} onExpired={onExpired} />}
    </div>
  );
}
