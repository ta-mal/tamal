import { type SyntheticEvent, useEffect, useRef, useState } from 'react';
import {
  type ApiClient,
  isApiError,
  type ReasonOption,
  type TenantSettings,
} from '@tamal/api-client';
import { useAdmin } from '../modules/admin/AdminContext';
import { S } from '../strings';
import { Spinner } from '../ui/Shell';
import { ExpenseColors } from './ExpenseColors';
import {
  cleanReasons,
  MAX_LABEL,
  MAX_REASONS,
  parseTips,
  type SettingsForm,
  updateFrom,
} from './settingsForm';

interface Props {
  api: ApiClient;
  /** Saved: back to the pairing screen. */
  onSaved: () => void;
  /** Leave without saving. */
  onCancel: () => void;
}

type Load = { k: 'loading' } | { k: 'error'; message: string } | { k: 'ready'; s: TenantSettings };

function words(error: unknown, fallback: string): string {
  return isApiError(error) && !error.unreachable ? error.messageEs : fallback;
}

/** One pick list: a row per reason, a button to add one. */
function Reasons({
  id,
  title,
  rows,
  invalid,
  onChange,
}: {
  id: string;
  title: string;
  rows: ReasonOption[];
  invalid: boolean;
  onChange: (rows: ReasonOption[]) => void;
}) {
  const last = useRef<HTMLInputElement>(null);
  const added = useRef(false);
  useEffect(() => {
    if (added.current) last.current?.focus();
    added.current = false;
  }, [rows.length]);
  return (
    <fieldset className="reasons" aria-describedby={invalid ? `${id}-error` : undefined}>
      <legend>{title}</legend>
      {rows.map((r, i) => (
        <div className="reason-row" key={`${id}-${r.code === '' ? `new-${String(i)}` : r.code}`}>
          <input
            ref={i === rows.length - 1 ? last : undefined}
            aria-label={`${title}: ${S.settings.reason} ${String(i + 1)}`}
            maxLength={MAX_LABEL}
            value={r.label_es}
            onChange={(e) => {
              onChange(rows.map((x, j) => (j === i ? { ...x, label_es: e.target.value } : x)));
            }}
          />
          <button
            type="button"
            className="btn btn-ghost"
            aria-label={S.settings.remove(r.label_es)}
            onClick={() => {
              onChange(rows.filter((_, j) => j !== i));
            }}
          >
            ×
          </button>
        </div>
      ))}
      {invalid && (
        <span id={`${id}-error`} className="field-error">
          {S.settings.reasonsError}
        </span>
      )}
      {rows.length < MAX_REASONS && (
        <button
          type="button"
          className="btn btn-outline reason-add"
          onClick={() => {
            added.current = true;
            onChange([...rows, { code: '', label_es: '' }]);
          }}
        >
          + {S.settings.add}
        </button>
      )}
    </fieldset>
  );
}

/** Ajustes: the restaurant's settings, and its types of expense with their colours (#2057). */
export function Settings(props: Props) {
  const admin = useAdmin();
  const [recolored, setRecolored] = useState<TenantSettings | null>(null);
  return (
    <div className="settings-page">
      <RestaurantForm {...props} recolored={recolored} />
      {admin !== null && <ExpenseColors admin={admin} onSettings={setRecolored} />}
    </div>
  );
}

/**
 * The restaurant's settings (contract 3, "Settings"): IVA, suggested tips, and the reasons a
 * cashier picks to cancel or discount. Saving them sends the whole form (the first save of a
 * restaurant stores everything) and goes back to the pairing screen.
 */
function RestaurantForm({
  api,
  onSaved,
  onCancel,
  recolored,
}: Props & {
  /** The settings after a chart colour was saved beside this form. */
  recolored: TenantSettings | null;
}) {
  const [load, setLoad] = useState<Load>({ k: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [rate, setRate] = useState('0.16');
  const [tipsText, setTipsText] = useState('');
  const [voids, setVoids] = useState<ReasonOption[]>([]);
  const [discounts, setDiscounts] = useState<ReasonOption[]>([]);
  const [bad, setBad] = useState<{ tips: boolean; voids: boolean; discounts: boolean } | null>(
    null,
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const run = { stopped: false };
    setLoad({ k: 'loading' });
    void (async () => {
      try {
        const s = await api.call('getSettings');
        if (run.stopped) return;
        setRate(s.default_tax_rate);
        setTipsText(s.tip_presets_pct.join(', '));
        setVoids(s.void_reasons);
        setDiscounts(s.discount_reasons);
        setLoad({ k: 'ready', s });
      } catch (error) {
        if (!run.stopped) setLoad({ k: 'error', message: words(error, S.settings.loadError) });
      }
    })();
    return () => {
      run.stopped = true;
    };
  }, [api, attempt]);

  // Only the colour changed since this form was read: its save is not a conflict. Two versions on,
  // somebody else changed something too, and it is.
  useEffect(() => {
    if (recolored === null) return;
    setLoad((l) =>
      l.k === 'ready' && l.s.version === recolored.version - 1 ? { k: 'ready', s: recolored } : l,
    );
  }, [recolored]);

  useEffect(() => {
    if (load.k === 'ready') title.current?.focus();
  }, [load.k]);

  async function save(s: TenantSettings) {
    const tips = parseTips(tipsText);
    const voidReasons = cleanReasons(voids);
    const discountReasons = cleanReasons(discounts);
    const check = {
      tips: tips === null,
      voids: voidReasons.length === 0,
      discounts: discountReasons.length === 0,
    };
    setBad(check);
    if (tips === null || voidReasons.length === 0 || discountReasons.length === 0) return;
    const form: SettingsForm = { rate, tips, voidReasons, discountReasons };
    setBusy(true);
    setProblem(null);
    try {
      await api.call('updateSettings', { body: updateFrom(s, form) });
      onSaved();
    } catch (error) {
      setProblem(words(error, S.settings.saveError));
      // Someone saved first: read the settings again, so the next save has their version.
      if (isApiError(error) && error.code === 'version_conflict') setAttempt((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  if (load.k === 'loading') {
    return (
      <section className="card card-glass stack narrow" aria-busy="true">
        <p>{S.settings.loading}</p>
        <Spinner />
      </section>
    );
  }
  if (load.k === 'error') {
    return (
      <section className="card card-glass stack narrow" aria-labelledby="settings-form-title">
        <h1 id="settings-form-title" className="title">
          {S.settings.title}
        </h1>
        <p className="notice notice-error" role="alert">
          {load.message}
        </p>
        <div className="row">
          <button
            type="button"
            className="btn btn-primary btn-pos"
            onClick={() => {
              setAttempt((n) => n + 1);
            }}
          >
            {S.settings.retry}
          </button>
          <button type="button" className="btn btn-outline btn-pos" onClick={onCancel}>
            {S.settings.cancel}
          </button>
        </div>
      </section>
    );
  }

  const s = load.s;
  function submit(e: SyntheticEvent) {
    e.preventDefault();
    void save(s);
  }
  return (
    <form
      className="card card-glass stack settings-form"
      aria-labelledby="settings-form-title"
      onSubmit={submit}
      noValidate
    >
      <h1 id="settings-form-title" className="title" tabIndex={-1} ref={title}>
        {S.settings.title}
      </h1>
      <p className="hint">{S.settings.intro}</p>
      <fieldset className="reasons">
        <legend>{S.settings.iva}</legend>
        <div className="choice-row">
          {(
            [
              ['0.16', S.settings.iva16],
              ['0.08', S.settings.iva8],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className="choice">
              <input
                type="radio"
                name="iva"
                value={value}
                checked={rate === value}
                onChange={() => {
                  setRate(value);
                }}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
        <span className="hint">{S.settings.ivaHint}</span>
      </fieldset>
      <div className="field">
        <label htmlFor="tips">{S.settings.tips}</label>
        <input
          id="tips"
          inputMode="decimal"
          value={tipsText}
          aria-invalid={bad?.tips === true}
          aria-describedby="tips-hint"
          onChange={(e) => {
            setTipsText(e.target.value);
            setBad(null);
          }}
        />
        <span id="tips-hint" className={bad?.tips === true ? 'field-error' : 'hint'}>
          {bad?.tips === true ? S.settings.tipsError : S.settings.tipsHint}
        </span>
      </div>
      <Reasons
        id="void"
        title={S.settings.voidReasons}
        rows={voids}
        invalid={bad?.voids === true}
        onChange={(rows) => {
          setVoids(rows);
          setBad(null);
        }}
      />
      <Reasons
        id="discount"
        title={S.settings.discountReasons}
        rows={discounts}
        invalid={bad?.discounts === true}
        onChange={(rows) => {
          setDiscounts(rows);
          setBad(null);
        }}
      />
      {problem !== null && (
        <p className="notice notice-error" role="alert">
          {problem}
        </p>
      )}
      <div className="row">
        <button type="submit" className="btn btn-primary btn-pos" disabled={busy}>
          {busy && <Spinner />}
          {S.settings.save}
        </button>
        <button type="button" className="btn btn-outline btn-pos" onClick={onCancel}>
          {S.settings.cancel}
        </button>
      </div>
    </form>
  );
}
