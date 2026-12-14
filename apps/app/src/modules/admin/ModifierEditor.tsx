import { useCallback, useEffect, useRef, useState } from 'react';
import { type ApiClient, isApiError, type ModifierGroup } from '@tamal/api-client';
import { S } from '../../strings';
import { Spinner } from '../../ui/Shell';
import { ModifierGroupForm } from './ModifierGroupForm';

/** `n` numbers each opening of a form: it is the form's React key and what a late answer must match. */
type Mode =
  { k: 'none' } | { k: 'new'; n: number } | { k: 'edit'; group: ModifierGroup; n: number };
type Load =
  { k: 'loading' } | { k: 'error'; message: string } | { k: 'ready'; groups: ModifierGroup[] };

/** Which form is open: a group's id, or 'new'. */
const modeKey = (m: { k: 'new' } | { k: 'edit'; group: ModifierGroup } | { k: 'none' }) =>
  m.k === 'edit' ? m.group.id : m.k === 'new' ? 'new' : '';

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

  // Goes up whenever a form is opened, so a form of the same group (or a second "new") opened
  // while an answer was on its way is told apart from the one that asked.
  const opened = useRef(0);

  // Opens a group's form, or a new one; the group already open keeps its form and its typing.
  function openForm(next: { k: 'new' } | { k: 'edit'; group: ModifierGroup }) {
    setNotice(null);
    if (modeKey(next) === modeKey(mode)) return;
    opened.current += 1;
    setMode({ ...next, n: opened.current });
  }

  // A form's answer may arrive after the user opened another group (the list stays usable
  // beside the form): it closes the form only if its own opening is still the open one. An
  // archived group's form closes whichever opening it is, since the group left the list (#813).
  function done(formN: number, message: string, archived?: string) {
    setNotice(message);
    setMode((current) => {
      if (current.k === 'none') return current;
      if (archived !== undefined && current.k === 'edit' && current.group.id === archived) {
        return { k: 'none' };
      }
      return current.n === formN ? { k: 'none' } : current;
    });
    reload();
  }

  const groups = load.k === 'ready' ? load.groups : [];
  return (
    <div className="menu-editor" data-editing={mode.k !== 'none'}>
      <div className="menu-list-side">
        <div className="menu-toolbar menu-toolbar-end">
          <button
            type="button"
            className="btn btn-primary btn-pos"
            onClick={() => {
              openForm({ k: 'new' });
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
                      openForm({ k: 'edit', group });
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
            key={mode.n}
            api={api}
            group={mode.k === 'edit' ? mode.group : null}
            onDone={(message, archived) => {
              done(mode.n, message, archived);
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
