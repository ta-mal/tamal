import { useCallback, useEffect, useState } from 'react';
import { type ApiClient, isApiError, type ModifierGroup } from '@tamal/api-client';
import { S } from '../../strings';
import { Spinner } from '../../ui/Shell';
import { ModifierGroupForm } from './ModifierGroupForm';

type Mode = { k: 'none' } | { k: 'new' } | { k: 'edit'; group: ModifierGroup };
type Load =
  { k: 'loading' } | { k: 'error'; message: string } | { k: 'ready'; groups: ModifierGroup[] };

/**
 * The menu's modifier groups (#158): a list, and a form to create one or to change its options,
 * how many may be picked and their extra price. Same layout as the dishes: on a phone the form
 * takes the place of the list; from a tablet up they sit side by side.
 */
export function ModifierEditor({ api, onExpired }: { api: ApiClient; onExpired: () => void }) {
  const [load, setLoad] = useState<Load>({ k: 'loading' });
  const [mode, setMode] = useState<Mode>({ k: 'none' });
  const [notice, setNotice] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const run = { stopped: false };
    void (async () => {
      try {
        const groups = await api.listAll('listModifierGroups');
        if (run.stopped) return;
        setLoad({ k: 'ready', groups: groups.filter((g) => g.is_active !== false) });
      } catch (error) {
        if (run.stopped) return;
        if (isApiError(error) && error.status === 401) onExpired();
        setLoad({
          k: 'error',
          message:
            isApiError(error) && !error.unreachable ? error.messageEs : S.modifiers.loadError,
        });
      }
    })();
    return () => {
      run.stopped = true;
    };
  }, [api, onExpired, attempt]);

  const reload = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  const groups = load.k === 'ready' ? load.groups : [];
  return (
    <div className="menu-editor" data-editing={mode.k !== 'none'}>
      <div className="menu-list-side">
        <div className="menu-toolbar menu-toolbar-end">
          <button
            type="button"
            className="btn btn-primary btn-pos"
            onClick={() => {
              setNotice(null);
              setMode({ k: 'new' });
            }}
          >
            ＋ {S.modifiers.newGroup}
          </button>
        </div>
        {notice !== null && (
          <p className="notice notice-ok" role="status">
            {notice}
          </p>
        )}
        {load.k === 'loading' && (
          <p aria-busy="true">
            <Spinner /> {S.modifiers.loading}
          </p>
        )}
        {load.k === 'error' && (
          <div className="stack">
            <p className="notice notice-error" role="alert">
              {load.message}
            </p>
            <button type="button" className="btn btn-outline btn-pos" onClick={reload}>
              {S.modifiers.retry}
            </button>
          </div>
        )}
        {load.k === 'ready' && groups.length === 0 && <p className="hint">{S.modifiers.empty}</p>}
        {groups.length > 0 && (
          <ul className="menu-list" aria-label={S.modifiers.listLabel}>
            {groups.map((group) => {
              const live = group.options.filter((o) => o.is_active !== false);
              return (
                <li key={group.id}>
                  <button
                    type="button"
                    className="menu-row"
                    aria-pressed={mode.k === 'edit' && mode.group.id === group.id}
                    onClick={() => {
                      setNotice(null);
                      setMode({ k: 'edit', group });
                    }}
                  >
                    <span className="menu-row-what">
                      <span className="menu-row-name">{group.name}</span>
                      <span className="menu-row-meta">{live.map((o) => o.name).join(', ')}</span>
                    </span>
                    <span className="menu-row-meta">
                      {(group.min_select ?? 0) > 0 ? S.modifiers.required : S.modifiers.optional}
                      {' · '}
                      {S.modifiers.options(live.length)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {mode.k !== 'none' && (
        <div className="menu-form-side">
          <ModifierGroupForm
            key={mode.k === 'edit' ? mode.group.id : 'new'}
            api={api}
            group={mode.k === 'edit' ? mode.group : null}
            onDone={(message) => {
              setNotice(message);
              setMode({ k: 'none' });
              reload();
            }}
            onCancel={() => {
              setMode({ k: 'none' });
            }}
          />
        </div>
      )}
    </div>
  );
}
