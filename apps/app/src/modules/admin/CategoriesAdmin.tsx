import { useEffect, useRef, useState } from 'react';
import { type ApiClient, type MenuCategory, newIdempotencyKey } from '@tamal/api-client';
import { S } from '../../strings';
import { Spinner } from '../../ui/Shell';
import {
  canMove,
  canMoveFirst,
  dishCounts,
  moveCategory,
  moveToFirst,
  newCategoryOrder,
  orderedCategories,
  undoMoves,
} from './categories';
import { checkName, type Move, replaceRow } from './floor';
import { EscForm, type Note, Notes, useRunner, useServerData } from './kit';

const T = S.menu.categories;

interface Loaded {
  categories: MenuCategory[];
  counts: Map<string, number>;
}

/**
 * A category's name (a new one or a new name for an old one), in a form of its own that closes
 * with Escape. `onSave` gets an idempotency key that stays the same until the name is edited, so
 * a retry after a lost answer cannot make two categories.
 */
function NameForm({
  id,
  formLabel,
  fieldLabel,
  initial,
  submit: submitLabel,
  busy,
  onSave,
  onCancel,
}: {
  id: string;
  formLabel: string;
  fieldLabel: string;
  initial: string;
  submit: string;
  busy: boolean;
  onSave: (name: string, key: string) => Promise<string | null>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const key = useRef(newIdempotencyKey());
  useEffect(() => {
    input.current?.focus();
  }, []);
  async function submit() {
    const checked = checkName(name);
    if (!checked.ok) {
      setError(T.nameError);
      return;
    }
    const problem = await onSave(checked.value, key.current);
    if (problem !== null) setError(problem);
  }
  return (
    <EscForm
      label={formLabel}
      className="admin-form"
      busy={busy}
      onSubmit={() => void submit()}
      onCancel={onCancel}
    >
      <div className="field admin-grow">
        <label htmlFor={id}>{fieldLabel}</label>
        <input
          id={id}
          ref={input}
          value={name}
          aria-invalid={error !== null}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
            key.current = newIdempotencyKey();
          }}
        />
        {error !== null && <span className="field-error">{error}</span>}
      </div>
      <div className="row">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {submitLabel}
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
  const [creating, setCreating] = useState(false);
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

  // The newest list, for a write that runs from a notice made a render ago (Deshacer).
  const latest = useRef(data);
  latest.current = data;

  const save = async (
    id: string,
    changes: { name?: string; sort_order?: number; is_active?: boolean },
  ) => {
    const row = latest.current?.categories.find((c) => c.id === id);
    if (row === undefined) return null;
    const saved = await api.call('updateMenuCategory', {
      path: { id },
      body: { ...changes, version: row.version },
    });
    change((d) => ({ ...d, categories: replaceRow(d.categories, saved) }));
    // the next write in a row reads the new version
    if (latest.current !== null) {
      latest.current = {
        ...latest.current,
        categories: replaceRow(latest.current.categories, saved),
      };
    }
    return saved;
  };

  /** Puts things back as they were: the notice's "Deshacer". */
  const undo = async (back: () => Promise<void>, focus: string) => {
    setNote(null);
    keep.current = focus;
    const problem = await run(
      async () => {
        await back();
        setNote({ text: T.undone, tone: 'ok' });
      },
      { reload: true },
    );
    if (problem !== null) {
      keep.current = null;
      setNote({ text: problem, tone: 'error' });
    }
  };

  /** One change that says so and offers "Deshacer". Gives back the failure, else null. */
  const undoable = async (
    focus: string,
    did: () => Promise<void>,
    text: string,
    back: () => Promise<void>,
    options: { reload?: boolean } = {},
  ) => {
    setNote(null);
    keep.current = focus;
    const problem = await run(async () => {
      await did();
      setNote({
        text,
        tone: 'ok',
        action: {
          label: T.undo,
          onClick: () => {
            void undo(back, focus);
          },
        },
      });
    }, options);
    // the form or button the focus was meant for may still be there: leave it where it is
    if (problem !== null) keep.current = null;
    return problem;
  };

  const move = (moves: Move[], id: string, text: (name: string) => string, focus: string) => {
    const name = shown.find((c) => c.id === id)?.name ?? '';
    if (moves.length === 0) return;
    const before = undoMoves(data?.categories ?? [], moves);
    void undoable(
      focus,
      async () => {
        for (const m of moves) await save(m.id, { sort_order: m.sort_order });
      },
      text(name),
      async () => {
        for (const m of before) await save(m.id, { sort_order: m.sort_order });
      },
      { reload: true },
    ).then((problem) => {
      if (problem !== null) setNote({ text: problem, tone: 'error' });
    });
  };

  const rename = async (category: MenuCategory, name: string) => {
    const focus = `rename-btn-${category.id}`;
    if (name === category.name) {
      keep.current = focus;
      setRenaming(null);
      return null;
    }
    const was = category.name;
    return undoable(
      focus,
      async () => {
        await save(category.id, { name });
        setRenaming(null);
      },
      T.renamed(name),
      async () => {
        await save(category.id, { name: was });
      },
    );
  };

  const toggle = async (category: MenuCategory) => {
    const hide = category.is_active !== false;
    const problem = await undoable(
      `hide-${category.id}`,
      async () => {
        await save(category.id, { is_active: !hide });
      },
      (hide ? T.hidden : T.shown)(category.name),
      async () => {
        await save(category.id, { is_active: hide });
      },
    );
    if (problem !== null) setNote({ text: problem, tone: 'error' });
  };

  const create = async (name: string, key: string) => {
    setNote(null);
    const problem = await run(async () => {
      const made = await api.call('createMenuCategory', {
        body: { name, sort_order: newCategoryOrder(latest.current?.categories ?? []) },
        idempotencyKey: key,
      });
      change((d) => ({ ...d, categories: [...d.categories, made] }));
      setNote({ text: T.created(made.name), tone: 'ok' });
      keep.current = 'new-category';
      setCreating(false);
    });
    return problem;
  };

  return (
    <div className="stack admin-screen" ref={root} tabIndex={-1}>
      <p className="hint">{T.hint}</p>
      <p className="hint">{T.firstNote}</p>
      {creating ? (
        <NameForm
          id="new-category-name"
          formLabel={T.newCategory}
          fieldLabel={T.newLabel}
          initial=""
          submit={T.create}
          busy={busy}
          onSave={create}
          onCancel={() => {
            keep.current = 'new-category';
            setCreating(false);
          }}
        />
      ) : (
        <div className="row">
          <button
            type="button"
            id="new-category"
            className="btn btn-primary"
            disabled={busy || data === null}
            onClick={() => {
              setNote(null);
              setCreating(true);
            }}
          >
            {T.newCategory}
          </button>
        </div>
      )}
      <Notes note={note} busy={busy} />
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
          {shown.map((c) => {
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
                  <NameForm
                    id={`rename-${c.id}`}
                    formLabel={T.renameWhat(c.name)}
                    fieldLabel={T.renameLabel}
                    initial={c.name}
                    submit={S.admin.common.save}
                    busy={busy}
                    onSave={(name) => rename(c, name)}
                    onCancel={() => {
                      keep.current = `rename-btn-${c.id}`;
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
                      disabled={busy || !canMoveFirst(shown, c.id)}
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
                      disabled={busy || !canMove(shown, c.id, -1)}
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
                      disabled={busy || !canMove(shown, c.id, 1)}
                      onClick={() => {
                        move(moveCategory(shown, c.id, 1), c.id, T.moved, `down-${c.id}`);
                      }}
                    >
                      <span aria-hidden="true">↓</span>
                    </button>
                    <button
                      type="button"
                      id={`rename-btn-${c.id}`}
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
