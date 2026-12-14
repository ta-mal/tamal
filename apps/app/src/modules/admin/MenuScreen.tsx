import { useState } from 'react';
import type { ApiClient } from '@tamal/api-client';
import { S } from '../../strings';
import { MenuEditor } from './MenuEditor';
import { ModifierEditor } from './ModifierEditor';

type Tab = 'dishes' | 'groups';

/** The menu section (#158): the dishes and their modifier groups, one screen each. */
export function MenuScreen({ api, onExpired }: { api: ApiClient; onExpired: () => void }) {
  const [tab, setTab] = useState<Tab>('dishes');
  const tabs: [Tab, string][] = [
    ['dishes', S.menu.tabDishes],
    ['groups', S.menu.tabGroups],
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
      {tab === 'dishes' ? (
        <MenuEditor api={api} onExpired={onExpired} />
      ) : (
        <ModifierEditor api={api} onExpired={onExpired} />
      )}
    </div>
  );
}
