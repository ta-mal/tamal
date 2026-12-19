import { type SyntheticEvent, useEffect, useId, useRef, useState } from 'react';
import { type ApiClient, isApiError, type ModifierGroup } from '@tamal/api-client';
import { S } from '../../strings';
import { Spinner } from '../../ui/Shell';
import { MAX_NAME } from './menuForm';
import {
  blankOption,
  type GroupErrors,
  type GroupForm,
  groupCreateBody,
  groupFormOf,
  groupUpdateBody,
  mergeFreshGroup,
  moveOption,
  validateGroup,
} from './modifierForm';

interface Props {
  api: ApiClient;
  /** The group being edited; none for a new one. */
  group: ModifierGroup | null;
  /** Saved or archived (then `archived` is the group's id): the list reloads and says so. */
  onDone: (notice: string, archived?: string) => void;
  onCancel: () => void;
}

function words(error: unknown, fallback: string): string {
  return isApiError(error) && !error.unreachable ? error.messageEs : fallback;
}

const newKey = (): string => crypto.randomUUID();

function start(group: ModifierGroup | null): GroupForm {
  return group === null
    ? { name: '', min: '0', max: '1', options: [blankOption(newKey()), blankOption(newKey())] }
    : groupFormOf(group);
}

/**
 * Create or edit one modifier group (#158): its name, how many options must and may be picked,
 * and the options with their extra price (typed in pesos, sent as integer centavos).
 */
export function ModifierGroupForm({ api, group, onDone, onCancel }: Props) {
  const id = useId();
  const [form, setForm] = useState<GroupForm>(() => start(group));
  const [errors, setErrors] = useState<GroupErrors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // The group the form last read: a conflict reloads it and keeps working from the new version.
  const [current, setCurrent] = useState(group);
  const name = useRef<HTMLInputElement>(null);
  const focusKey = useRef<string | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    name.current?.focus();
  }, []);

  // One key per attempt at a create, kept while it is retried with the same data, so an answer
  // lost on the way cannot make two groups; any edit of the form makes a new attempt.
  const attempt = useRef<string | null>(null);

  function set(change: Partial<GroupForm>) {
    attempt.current = null;
    setForm((f) => ({ ...f, ...change }));
    setErrors({});
    setProblem(null);
  }

  function setRow(key: string, change: Partial<GroupForm['options'][number]>) {
    set({ options: form.options.map((o) => (o.key === key ? { ...o, ...change } : o)) });
  }

  async function save(e: SyntheticEvent) {
    e.preventDefault();
    const found = validateGroup(form);
    if (Object.keys(found).length > 0) {
      setErrors(found);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      if (current === null) {
        attempt.current ??= crypto.randomUUID();
        const made = await api.call('createModifierGroup', {
          body: groupCreateBody(form),
          idempotencyKey: attempt.current,
        });
        onDone(S.modifiers.created(made.name));
        return;
      }
      const body = groupUpdateBody(current, form);
      if (body === null) {
        setProblem(S.modifiers.nothingChanged);
        return;
      }
      const saved = await api.call('updateModifierGroup', { path: { id: current.id }, body });
      onDone(S.modifiers.saved(saved.name));
    } catch (error) {
      setProblem(words(error, S.modifiers.saveError));
      if (current !== null && isApiError(error) && error.code === 'version_conflict') {
        try {
          const fresh = await api.call('getModifierGroup', { path: { id: current.id } });
          setCurrent(fresh);
          setForm((typed) => mergeFreshGroup(current, fresh, typed));
          setProblem(S.modifiers.changedMeanwhile);
        } catch {
          // The first message stands.
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function archive() {
    if (current === null) return;
    setBusy(true);
    setProblem(null);
    try {
      await api.call('archiveModifierGroup', { path: { id: current.id } });
      onDone(S.modifiers.archived(current.name), current.id);
    } catch (error) {
      setConfirming(false);
      setProblem(words(error, S.modifiers.saveError));
    } finally {
      setBusy(false);
    }
  }

  const badRows = new Set(errors.rows ?? []);
  return (
    <form
      className="card card-glass stack menu-form"
      aria-labelledby={`${id}-title`}
      onSubmit={(e) => {
        void save(e);
      }}
      noValidate
    >
      <h3 id={`${id}-title`} className="pane-title">
        {current === null ? S.modifiers.createTitle : S.modifiers.editTitle}
      </h3>
      <div className="field">
        <label htmlFor={`${id}-name`}>{S.modifiers.name}</label>
        <input
          id={`${id}-name`}
          ref={name}
          value={form.name}
          maxLength={MAX_NAME}
          autoComplete="off"
          aria-invalid={errors.name === true}
          aria-describedby={`${id}-name-hint`}
          onChange={(e) => {
            set({ name: e.target.value });
          }}
        />
        <span id={`${id}-name-hint`} className={errors.name === true ? 'field-error' : 'hint'}>
          {errors.name === true ? S.modifiers.nameError : S.modifiers.nameHint}
        </span>
      </div>
      <div className="menu-form-row">
        <div className="field">
          <label htmlFor={`${id}-min`}>{S.modifiers.min}</label>
          <input
            id={`${id}-min`}
            inputMode="numeric"
            autoComplete="off"
            value={form.min}
            aria-invalid={errors.min === true}
            aria-describedby={`${id}-min-hint`}
            onChange={(e) => {
              set({ min: e.target.value });
            }}
          />
          <span id={`${id}-min-hint`} className={errors.min === true ? 'field-error' : 'hint'}>
            {errors.min === true ? S.modifiers.minError : S.modifiers.minHint}
          </span>
        </div>
        <div className="field">
          <label htmlFor={`${id}-max`}>{S.modifiers.max}</label>
          <input
            id={`${id}-max`}
            inputMode="numeric"
            autoComplete="off"
            value={form.max}
            aria-invalid={errors.max === true}
            aria-describedby={errors.max === true ? `${id}-max-error` : undefined}
            onChange={(e) => {
              set({ max: e.target.value });
            }}
          />
          {errors.max === true && (
            <span id={`${id}-max-error`} className="field-error">
              {S.modifiers.maxError}
            </span>
          )}
        </div>
      </div>
      <fieldset className="field menu-options">
        <legend>{S.modifiers.optionsLegend}</legend>
        <ul className="menu-option-rows">
          {form.options.map((row, n) => (
            <li key={row.key} className="menu-option-row">
              <input
                aria-label={S.modifiers.optionName(n + 1)}
                value={row.name}
                maxLength={MAX_NAME}
                autoComplete="off"
                aria-invalid={badRows.has(row.key)}
                aria-describedby={badRows.has(row.key) ? `${id}-options-note` : undefined}
                ref={(el) => {
                  if (el !== null && focusKey.current === row.key) {
                    focusKey.current = null;
                    el.focus();
                  }
                }}
                onChange={(e) => {
                  setRow(row.key, { name: e.target.value });
                }}
              />
              <span className="money-input">
                <span aria-hidden="true">$</span>
                <input
                  aria-label={S.modifiers.optionPrice(n + 1)}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.00"
                  value={row.price}
                  aria-invalid={badRows.has(row.key)}
                  aria-describedby={badRows.has(row.key) ? `${id}-options-note` : undefined}
                  onChange={(e) => {
                    setRow(row.key, { price: e.target.value });
                  }}
                />
              </span>
              <span className="menu-option-tools">
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  aria-label={S.modifiers.moveUp(n + 1)}
                  disabled={n === 0}
                  onClick={() => {
                    set({ options: moveOption(form.options, n, -1) });
                  }}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  aria-label={S.modifiers.moveDown(n + 1)}
                  disabled={n === form.options.length - 1}
                  onClick={() => {
                    set({ options: moveOption(form.options, n, 1) });
                  }}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  aria-label={S.modifiers.removeOption(n + 1)}
                  onClick={() => {
                    // The row's button is about to go: focus moves to the row that takes its
                    // place (the one before it when it was the last), else to "Agregar opción".
                    const next = form.options[n + 1] ?? form.options[n - 1];
                    if (next === undefined) addButton.current?.focus();
                    else focusKey.current = next.key;
                    set({ options: form.options.filter((o) => o.key !== row.key) });
                  }}
                >
                  ✕
                </button>
              </span>
            </li>
          ))}
        </ul>
        <span
          id={`${id}-options-note`}
          className={errors.rows !== undefined || errors.options === true ? 'field-error' : 'hint'}
        >
          {errors.options === true
            ? S.modifiers.optionsError
            : errors.rows !== undefined
              ? S.modifiers.optionRowError
              : S.modifiers.optionPriceHint}
        </span>
        <button
          type="button"
          ref={addButton}
          className="btn btn-outline btn-pos"
          onClick={() => {
            const added = blankOption(newKey());
            focusKey.current = added.key;
            set({ options: [...form.options, added] });
          }}
        >
          ＋ {S.modifiers.addOption}
        </button>
      </fieldset>
      {problem !== null && (
        <p className="notice notice-error" role="alert">
          {problem}
        </p>
      )}
      {confirming && current !== null ? (
        <div className="tablet-confirm" role="alertdialog" aria-labelledby={`${id}-ask`}>
          <strong id={`${id}-ask`} className="tablet-confirm-title">
            {S.modifiers.archiveTitle(current.name)}
          </strong>
          <p className="tablet-confirm-body">{S.modifiers.archiveBody}</p>
          <div className="row">
            <button
              type="button"
              className="btn btn-destructive btn-pos"
              disabled={busy}
              onClick={() => {
                void archive();
              }}
            >
              {busy && <Spinner />}
              {S.modifiers.archiveYes}
            </button>
            <button
              type="button"
              className="btn btn-outline btn-pos"
              onClick={() => {
                setConfirming(false);
              }}
            >
              {S.modifiers.cancel}
            </button>
          </div>
        </div>
      ) : (
        <div className="row menu-form-actions">
          <button type="submit" className="btn btn-primary btn-pos" disabled={busy}>
            {busy && <Spinner />}
            {current === null ? S.modifiers.create : S.modifiers.save}
          </button>
          <button type="button" className="btn btn-outline btn-pos" onClick={onCancel}>
            {S.modifiers.cancel}
          </button>
          {current !== null && (
            <button
              type="button"
              className="btn btn-ghost btn-pos menu-archive"
              disabled={busy}
              onClick={() => {
                setConfirming(true);
              }}
            >
              {S.modifiers.archive}
            </button>
          )}
        </div>
      )}
    </form>
  );
}
