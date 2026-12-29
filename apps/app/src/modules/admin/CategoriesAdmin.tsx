import { useEffect, useRef, useState } from 'react';
import type { ApiClient, MenuCategory } from '@tamal/api-client';
import { S } from '../../strings';
import { Spinner } from '../../ui/Shell';
import { dishCounts, moveCategory, moveToFirst, orderedCategories } from './categories';
import { checkName, type Move, replaceRow } from './floor';
import { EscForm, type Note, Notes, useRunner, useServerData } from './kit';

const T = S.menu.categories;

interface Loaded {
  categories: MenuCategory[];
  counts: Map<string, number>;
}

/** A category's new name, in a form of its own that closes with Escape. */
function RenameForm({
  category,
  busy,
  onSave,
  onCancel,
}: {
  category: MenuCategory;
  busy: boolean;
  onSave: (name: string) => Promise<string | null>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(category.name);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  async function submit() {
    const checked = checkName(name);
    if (!checked.ok) {
      setError(T.nameError);
      return;
    }
    const problem = await onSave(checked.value);
    if (problem !== null) setError(problem);
  }
  return (
    <EscForm
      label={T.renameWhat(category.name)}
      className="admin-form"
      busy={busy}
      onSubmit={() => void submit()}
      onCancel={onCancel}
    >
      <div className="field admin-grow">
        <label htmlFor={`rename-${category.id}`}>{T.renameLabel}</label>
        <input
          id={`rename-${category.id}`}
          ref={input}
          value={name}
          aria-invalid={error !== null}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
        />
        {error !== null && <span className="field-error">{error}</span>}
      </div>
      <div className="row">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {S.admin.common.save}
        </button>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onCancel}>
          {S.admin.common.cancel}
        </button>
      </div>
    </EscForm>
  );
}

/**
 * The menu's categories (TM-1934): the order the tablet shows them in, a new name, hidden or
 * shown. Each tap saves at once; the tablets get it with their next sync.
 */
export function CategoriesAdmin({ api, onExpired }: { api: ApiClient; onExpired: () => void }) {
  const [note, setNote] = useState<Note | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const keep = useRef<string | null>(null);
  const { data, failed, reload, change } = useServerData<Loaded>(
    async () => {
      const [categories, items] = await Promise.all([
        api.listAll('listMenuCategories', { query: { include_inactive: true } }),
        api.listAll('listMenuItems'),
      ]);
      return { categories, counts: dishCounts(items) };
    },
    api,
    onExpired,
    T.loadError,
  );
  const { busy, run } = useRunner(onExpired, reload);
  const shown = orderedCategories(data?.categories ?? []);

  // A row that moved keeps the keyboard where it was (the browser may drop it with the move).
  useEffect(() => {
    const id = keep.current;
    if (id === null || busy) return;
    keep.current = null;
    const target = document.getElementById(id);
    const usable = target instanceof HTMLButtonElement && !target.disabled;
    (usable ? target : root.current)?.focus({ preventScroll: true });
  });

  const save = async (
    id: string,
    changes: { name?: string; sort_order?: number; is_active?: boolean },
  ) => {
    const row = data?.categories.find((c) => c.id === id);
    if (row === undefined) return null;
    const saved = await api.call('updateMenuCategory', {
      path: { id },
      body: { ...changes, version: row.version },
    });
    change((d) => ({ ...d, categories: replaceRow(d.categories, saved) }));
    return saved;
  };

  const move = (moves: Move[], id: string, text: (name: string) => string, focus: string) => {
    const name = shown.find((c) => c.id === id)?.name ?? '';
    if (moves.length === 0) return;
    setNote(null);
    keep.current = focus;
    void run(
      async () => {
        for (const m of moves) await save(m.id, { sort_order: m.sort_order });
        setNote({ text: text(name), tone: 'ok' });
      },
      { reload: true },
    ).then((problem) => {
      if (problem !== null) setNote({ text: problem, tone: 'error' });
    });
  };

  const rename = async (category: MenuCategory, name: string) => {
    if (name === category.name) {
      setRenaming(null);
      return null;
    }
    setNote(null);
    return run(async () => {
      const saved = await save(category.id, { name });
      setNote({ text: T.renamed(saved?.name ?? name), tone: 'ok' });
      setRenaming(null);
    });
  };

  const toggle = async (category: MenuCategory) => {
    const hide = category.is_active !== false;
    setNote(null);
    keep.current = `hide-${category.id}`;
    const problem = await run(async () => {
      await save(category.id, { is_active: !hide });
      setNote({ text: (hide ? T.hidden : T.shown)(category.name), tone: 'ok' });
    });
    if (problem !== null) setNote({ text: problem, tone: 'error' });
  };

  return (
    <div className="stack admin-screen" ref={root} tabIndex={-1}>
      <p className="hint">{T.hint}</p>
      <p className="hint">{T.firstNote}</p>
      <Notes note={note} />
      {failed !== null && (
        <div className="stack">
          <p className="notice notice-error" role="alert">
            {failed}
          </p>
          <button type="button" className="btn btn-outline" onClick={reload}>
            {S.admin.common.retry}
          </button>
        </div>
      )}
      {data === null ? (
        failed === null && (
          <p className="progress">
            <Spinner />
            {T.loading}
          </p>
        )
      ) : shown.length === 0 ? (
        <p className="lead">{T.empty}</p>
      ) : (
        <ul className="tablet-list" aria-label={T.list}>
          {shown.map((c, index) => {
            const dishes = data.counts.get(c.id) ?? 0;
            const hidden = c.is_active === false;
            const cannotHide = !hidden && dishes > 0;
            return (
              <li key={c.id} className="tablet-row">
                <div className="tablet-what">
                  <p className="tablet-name">{c.name}</p>
                  <p className="tablet-meta">
                    {T.dishes(dishes)}
                    {hidden ? ` · ${T.hiddenTag}` : ''}
                  </p>
                  {cannotHide && <p className="tablet-meta">{T.hideBlocked}</p>}
                </div>
                {renaming === c.id ? (
                  <RenameForm
                    category={c}
                    busy={busy}
                    onSave={(name) => rename(c, name)}
                    onCancel={() => {
                      setRenaming(null);
                    }}
                  />
                ) : (
                  <div className="admin-actions">
                    <button
                      type="button"
                      id={`first-${c.id}`}
                      className="btn btn-outline"
                      aria-label={T.firstWhat(c.name)}
                      disabled={busy || index === 0}
                      onClick={() => {
                        move(moveToFirst(shown, c.id), c.id, T.movedFirst, `first-${c.id}`);
                      }}
                    >
                      {T.first}
                    </button>
                    <button
                      type="button"
                      id={`up-${c.id}`}
                      className="btn btn-outline btn-icon"
                      aria-label={S.admin.common.up(c.name)}
                      disabled={busy || index === 0}
                      onClick={() => {
                        move(moveCategory(shown, c.id, -1), c.id, T.moved, `up-${c.id}`);
                      }}
                    >
                      <span aria-hidden="true">↑</span>
                    </button>
                    <button
                      type="button"
                      id={`down-${c.id}`}
                      className="btn btn-outline btn-icon"
                      aria-label={S.admin.common.down(c.name)}
                      disabled={busy || index === shown.length - 1}
                      onClick={() => {
                        move(moveCategory(shown, c.id, 1), c.id, T.moved, `down-${c.id}`);
                      }}
                    >
                      <span aria-hidden="true">↓</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline"
                      aria-label={T.renameWhat(c.name)}
                      disabled={busy}
                      onClick={() => {
                        setNote(null);
                        setRenaming(c.id);
                      }}
                    >
                      {T.rename}
                    </button>
                    <button
                      type="button"
                      id={`hide-${c.id}`}
                      className="btn btn-outline"
                      aria-label={hidden ? T.showWhat(c.name) : T.hideWhat(c.name)}
                      disabled={busy || cannotHide}
                      onClick={() => void toggle(c)}
                    >
                      {hidden ? T.show : T.hide}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
