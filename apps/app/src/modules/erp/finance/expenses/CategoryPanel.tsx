import { useId, useRef, useState } from 'react';
import {
  type ExpenseCategory,
  type ExpenseKind,
  isApiError,
  newIdempotencyKey,
  type PaletteColor,
} from '@tamal/api-client';
import { ColorPicker } from '../../../../ui/ColorPicker';
import { SlidePanel } from '../../../../ui/SlidePanel';
import { SlideTabs } from '../../../../ui/SlideTabs';
import type { AdminContextValue } from '../../../admin/AdminContext';
import { named } from '../../inventory/rules';
import { FALLBACK_CATEGORY, leastUsedColor, noAnswer } from './expenses';
import { EXPENSES_ES } from './expensesStrings';

const T = EXPENSES_ES.types;

interface Form {
  name: string;
  kind: ExpenseKind;
  color: PaletteColor;
  is_active: boolean;
}
const FIELDS = ['name', 'kind', 'color', 'is_active'] as const;
const formOf = (c: ExpenseCategory): Form => ({
  name: c.name,
  kind: c.kind,
  color: c.color,
  is_active: c.is_active !== false,
});
const differ = (a: Form, b: Form) => FIELDS.filter((field) => a[field] !== b[field]);

/**
 * A new type of expense, or one to change. While a save has no answer nothing can be changed:
 * Guardar sends that same save again, which the server stores once.
 */
export function CategoryPanel({
  admin,
  category: opened,
  all,
  onSaved,
  onStale,
  onClose,
}: {
  admin: AdminContextValue;
  /** The one to change; none for a new one. */
  category?: ExpenseCategory | undefined;
  /** Every type, the inactive ones too: two cannot share a name. */
  all: readonly ExpenseCategory[];
  onSaved: (category: ExpenseCategory) => void;
  /** The list may be old: somebody else changed it, or a save may be stored. */
  onStale: () => void;
  onClose: () => void;
}) {
  const { api, onExpired } = admin;
  const ids = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  /** What the server has: the one it opened with, or a newer one after a conflict. */
  const [category, setCategory] = useState(opened);
  const [start, setStart] = useState<Form>(() =>
    opened === undefined
      ? { name: '', kind: 'variable', color: leastUsedColor(all), is_active: true }
      : formOf(opened),
  );
  const [typed, setTyped] = useState(start);
  const [tried, setTried] = useState(false);
  /** A name the server refused, before the list says who has it. */
  const [taken, setTaken] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** The last save had no answer: it may be stored. */
  const [doubt, setDoubt] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [key] = useState(newIdempotencyKey);

  const form = { ...typed, name: typed.name.trim() };
  const changed = differ(form, start);
  const fallback = category?.name === FALLBACK_CATEGORY;
  const twin =
    form.name === start.name
      ? undefined
      : named(
          all.filter((c) => c.id !== category?.id),
          form.name,
        );
  const badName =
    form.name === ''
      ? T.needName
      : twin === undefined
        ? undefined
        : twin.is_active === false
          ? T.existsInactive
          : T.exists;
  // what may be stored is in the list by now: it is not somebody else's name
  const nameError =
    tried && !doubt ? (badName ?? (form.name === taken ? T.exists : undefined)) : undefined;
  const put = (next: Partial<Form>) => {
    setTyped((f) => ({ ...f, ...next }));
  };
  const toName = () => {
    requestAnimationFrame(() => nameRef.current?.focus());
  };

  const send = () => {
    if (category === undefined) {
      const { name, kind, color } = form;
      return api.call('createExpenseCategory', {
        body: { name, kind, color },
        idempotencyKey: key,
      });
    }
    return api.call('updateExpenseCategory', {
      path: { id: category.id },
      body: {
        ...Object.fromEntries(changed.map((field) => [field, form[field]])),
        version: category.version,
      },
    });
  };

  /** Somebody changed it meanwhile, or the save before this one did get there. */
  const conflicted = async (was: ExpenseCategory, words: string) => {
    const now = await api.call('getExpenseCategory', { path: { id: was.id } }).catch(() => null);
    if (now === null) {
      setFailure(doubt ? T.unknown : words);
      return;
    }
    const theirs = formOf(now);
    if (differ(theirs, form).length === 0) {
      onSaved(now);
      return;
    }
    // theirs, except in what only this person touched: nothing goes over a change unseen. In doubt,
    // all of theirs: a value equal to `start` may be one put back over the save with no answer
    const both = differ(theirs, start);
    const mine = doubt ? [] : changed.filter((field) => !both.includes(field));
    setTyped({ ...theirs, ...Object.fromEntries(mine.map((field) => [field, typed[field]])) });
    setStart(theirs);
    setCategory(now);
    setDoubt(false);
    setFailure(words);
    onStale();
  };

  const save = async () => {
    setTried(true);
    if (!doubt && badName !== undefined) {
      toName();
      return;
    }
    setSaving(true);
    setFailure(null);
    setTaken(null);
    try {
      onSaved(await send());
    } catch (error) {
      if (noAnswer(error)) {
        setDoubt(true);
        setFailure(T.unknown);
      } else if (isApiError(error)) {
        if (error.status === 401) onExpired();
        else if (error.code === 'version_conflict' && category !== undefined)
          await conflicted(category, error.messageEs);
        else {
          // the server read this very save and refused it, so an earlier try was not stored
          if (error.status !== 403) setDoubt(false);
          if (error.code === 'conflict' && form.name !== FALLBACK_CATEGORY) {
            setTaken(form.name);
            toName();
          } else setFailure(error.messageEs);
          onStale();
        }
      }
    }
    setSaving(false);
  };

  return (
    <SlidePanel
      title={category === undefined ? T.newTitle : T.editTitle}
      dirty={doubt || differ(typed, start).length > 0}
      busy={saving}
      onClose={() => {
        if (doubt) onStale();
        onClose();
      }}
      footer={
        <>
          {failure !== null && (
            <p className="field-error" role="alert">
              {failure}
            </p>
          )}
          <button
            type="submit"
            form={`${ids}-form`}
            className="btn btn-primary"
            disabled={saving || (category !== undefined && changed.length === 0)}
          >
            {saving ? EXPENSES_ES.sheet.saving : EXPENSES_ES.sheet.save}
          </button>
        </>
      }
    >
      <form
        id={`${ids}-form`}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <fieldset className="color-form" disabled={saving || doubt}>
          <div className="field">
            <label htmlFor={`${ids}-name`}>{T.name}</label>
            <input
              ref={nameRef}
              id={`${ids}-name`}
              type="text"
              maxLength={120}
              autoComplete="off"
              readOnly={fallback}
              aria-invalid={nameError !== undefined}
              aria-describedby={nameError === undefined ? undefined : `${ids}-name-error`}
              value={typed.name}
              onChange={(e) => {
                put({ name: e.target.value });
              }}
            />
            {nameError !== undefined && (
              <span id={`${ids}-name-error`} className="field-error" role="alert">
                {nameError}
              </span>
            )}
          </div>
          <div className="field">
            <span className="color-form-label" aria-hidden="true">
              {T.kind}
            </span>
            <SlideTabs
              label={T.kind}
              options={[
                { value: 'fixed', label: T.kinds.fixed },
                { value: 'variable', label: T.kinds.variable },
              ]}
              value={typed.kind}
              onChange={(kind) => {
                put({ kind });
              }}
            />
          </div>
          <div className="field">
            <span className="color-form-label" aria-hidden="true">
              {T.color}
            </span>
            <ColorPicker
              label={T.color}
              value={typed.color}
              onChange={(color) => {
                put({ color });
              }}
            />
          </div>
          {category !== undefined && !(fallback && start.is_active) && (
            <div className="field">
              <span className="color-form-label" aria-hidden="true">
                {T.state}
              </span>
              <SlideTabs
                label={T.state}
                options={[
                  { value: 'on', label: T.active },
                  { value: 'off', label: T.inactive },
                ]}
                value={typed.is_active ? 'on' : 'off'}
                onChange={(state) => {
                  put({ is_active: state === 'on' });
                }}
              />
            </div>
          )}
        </fieldset>
      </form>
    </SlidePanel>
  );
}
