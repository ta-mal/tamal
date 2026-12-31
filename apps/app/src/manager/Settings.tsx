import {
  lazy,
  type RefObject,
  Suspense,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';
import {
  type ApiClient,
  isApiError,
  type ReasonOption,
  type TenantSettings,
} from '@tamal/api-client';
import { useAdmin } from '../modules/admin/AdminContext';
import { noAnswer } from '../noAnswer';
import { S } from '../strings';
import { Spinner } from '../ui/Shell';
import { SlideTabs } from '../ui/SlideTabs';
import {
  cleanReasons,
  isStored,
  MAX_LABEL,
  MAX_REASONS,
  mergeTyped,
  onlyRecolored,
  parseTips,
  sameTyped,
  type SettingsForm,
  typedFrom,
  type TypedSettings,
  updateFrom,
} from './settingsForm';

interface Props {
  api: ApiClient;
  /** Saved: back to the pairing screen. */
  onSaved: () => void;
  /** Leave without saving. */
  onCancel: () => void;
  /** Something is typed and not saved: every other way out asks first. */
  onUnsaved: (now: Unsaved) => void;
}

/** `sent`: it went to the server, and nobody knows yet if it is stored. */
export type Unsaved = 'typed' | 'sent' | null;

const FIELD: Record<keyof TypedSettings, string> = {
  rate: S.settings.iva,
  tips: S.settings.tips,
  voids: S.settings.voidReasons,
  discounts: S.settings.discountReasons,
};

/** `lost`: no answer came, so the same save goes again and nothing else can be typed. */
interface SaveProblem {
  text: string;
  lost: boolean;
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

/** It uses the ERP's code, which a tablet does not download to start (05-app-shell.md §1). */
const ExpenseColors = lazy(() =>
  import('./ExpenseColors').then(
    (file) => ({ default: file.ExpenseColors }),
    () => ({ default: NotDownloaded }),
  ),
);

function NotDownloaded() {
  return (
    <div className="module-error card card-glass type-colors" role="alert">
      <h2 className="title">{S.shell.loadFailedTitle}</h2>
      <p>{S.shell.loadFailedBody}</p>
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => {
          window.location.reload();
        }}
      >
        {S.shell.reload}
      </button>
    </div>
  );
}

/** Ajustes: the restaurant's settings, and its types of expense with their colours (#2057). */
export function Settings(props: Props) {
  const admin = useAdmin();
  const [view, setView] = useState<'form' | 'colors'>('form');
  const title = useRef<HTMLHeadingElement>(null);
  /** Why the last save of the form did not go through. */
  const [problem, setProblem] = useState<SaveProblem | null>(null);
  /** The settings saved while a type or a colour was being typed over the page: it stays. */
  const [stayed, setStayed] = useState<TenantSettings | null>(null);
  const typing = useRef(false);
  const onPanel = useCallback((open: boolean) => {
    typing.current = open;
  }, []);
  return (
    <div className="settings-page" data-view={view}>
      <header className="module-head">
        <h1 id="settings-form-title" className="title" tabIndex={-1} ref={title}>
          {S.settings.title}
        </h1>
      </header>
      {/* Where both do not fit side by side. The other one is only hidden: nothing typed is lost. */}
      {admin !== null && (
        <div className="settings-views">
          <SlideTabs
            look="line"
            label={S.settings.views}
            options={[
              { value: 'form', label: S.settings.restaurantView },
              { value: 'colors', label: S.settings.colorsView },
            ]}
            value={view}
            onChange={setView}
          />
          {/* the form is hidden, and its notice with it */}
          {view === 'colors' && problem !== null && (
            <p className="notice notice-error" role="alert">
              {problem.text}
            </p>
          )}
        </div>
      )}
      <RestaurantForm
        {...props}
        title={title}
        problem={problem}
        setProblem={setProblem}
        stays={() => typing.current}
        onStayed={setStayed}
      />
      {admin !== null && (
        <Suspense fallback={<Spinner />}>
          <ExpenseColors admin={admin} saved={stayed} onPanel={onPanel} />
        </Suspense>
      )}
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
  onUnsaved,
  title,
  problem,
  setProblem,
  stays,
  onStayed,
}: Props & {
  title: RefObject<HTMLHeadingElement | null>;
  problem: SaveProblem | null;
  setProblem: (now: SaveProblem | null) => void;
  /** Something is open over the page: a save that lands does not take the person away from it. */
  stays: () => boolean;
  onStayed: (saved: TenantSettings) => void;
}) {
  const [load, setLoad] = useState<Load>({ k: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [form, setForm] = useState<TypedSettings>({ rate: '', tips: '', voids: [], discounts: [] });
  const [bad, setBad] = useState<{ tips: boolean; voids: boolean; discounts: boolean } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const doubt = problem?.lost === true;
  const unsaved: Unsaved =
    load.k !== 'ready'
      ? null
      : busy || doubt
        ? 'sent'
        : sameTyped(form, typedFrom(load.s))
          ? null
          : 'typed';

  useEffect(() => {
    onUnsaved(unsaved);
    return () => {
      onUnsaved(null);
    };
  }, [unsaved, onUnsaved]);

  // They left while it was being saved: the answer is told where they are, and moves nobody.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const done = (saved: TenantSettings) => {
    if (here.current && !stays()) {
      onSaved();
      return;
    }
    toast.success(S.settings.saved);
    setForm(typedFrom(saved));
    setLoad({ k: 'ready', s: saved });
    onStayed(saved);
  };

  // The button was disabled while it saved, and the browser dropped the focus.
  const saveButton = useRef<HTMLButtonElement>(null);
  const waited = useRef(false);
  useEffect(() => {
    if (!busy && waited.current && document.activeElement === document.body)
      saveButton.current?.focus();
    waited.current = busy;
  }, [busy]);

  useEffect(() => {
    const run = { stopped: false };
    setLoad({ k: 'loading' });
    void (async () => {
      try {
        const s = await api.call('getSettings');
        if (run.stopped) return;
        setForm(typedFrom(s));
        setLoad({ k: 'ready', s });
      } catch (error) {
        if (!run.stopped) setLoad({ k: 'error', message: words(error, S.settings.loadError) });
      }
    })();
    return () => {
      run.stopped = true;
    };
  }, [api, attempt]);

  useEffect(() => {
    if (load.k === 'ready') title.current?.focus();
  }, [load.k, title]);

  const put = (next: Partial<TypedSettings>) => {
    setForm((now) => ({ ...now, ...next }));
    setBad(null);
    setProblem(null);
  };

  async function save(s: TenantSettings, again = doubt) {
    const tips = parseTips(form.tips);
    const voidReasons = cleanReasons(form.voids);
    const discountReasons = cleanReasons(form.discounts);
    const check = {
      tips: tips === null,
      voids: voidReasons.length === 0,
      discounts: discountReasons.length === 0,
    };
    setBad(check);
    if (tips === null || voidReasons.length === 0 || discountReasons.length === 0) return;
    const sent: SettingsForm = { rate: form.rate, tips, voidReasons, discountReasons };
    setBusy(true);
    setProblem(null);
    try {
      done(await api.call('updateSettings', { body: updateFrom(s, sent) }));
    } catch (error) {
      const lost = noAnswer(error);
      if (!lost && isApiError(error) && error.code === 'version_conflict') {
        const now = await api.call('getSettings').catch(() => null);
        if (now === null && again) {
          setProblem({ text: S.settings.saveUnknown, lost: true });
          return;
        }
        if (now !== null) {
          // The save before this one had no answer, and it is what the server has.
          if (again && isStored(now, sent)) {
            done(now);
            return;
          }
          if (onlyRecolored(s, now)) {
            await save(now, again);
            return;
          }
          // Someone saved first: the next save has their version, and what was typed stays.
          const { form: merged, both } = mergeTyped(typedFrom(s), form, typedFrom(now));
          setForm(merged);
          setLoad({ k: 'ready', s: now });
          const also = both.map((k) => FIELD[k]).join(', ');
          if (!here.current) toast.error(error.messageEs);
          setProblem({
            text:
              also === '' ? error.messageEs : `${error.messageEs} ${S.settings.alsoChanged(also)}`,
            lost: false,
          });
          return;
        }
      }
      const text = lost ? S.settings.saveUnknown : words(error, S.settings.saveError);
      if (!here.current) toast.error(lost ? S.settings.leftUnknown : text);
      setProblem({ text, lost });
    } finally {
      setBusy(false);
    }
  }

  if (load.k === 'loading') {
    return (
      <section className="card card-glass stack settings-form" aria-busy="true">
        <p>{S.settings.loading}</p>
        <Spinner />
      </section>
    );
  }
  if (load.k === 'error') {
    return (
      <section
        className="card card-glass stack settings-form"
        aria-labelledby="settings-form-title"
      >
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
    if (!busy) void save(s);
  }
  return (
    <form
      className="card card-glass stack settings-form"
      aria-labelledby="settings-form-title"
      onSubmit={submit}
      noValidate
    >
      <p className="hint">{S.settings.intro}</p>
      <fieldset className="admin-fields" disabled={busy || doubt}>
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
                  checked={form.rate === value}
                  onChange={() => {
                    put({ rate: value });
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
            value={form.tips}
            aria-invalid={bad?.tips === true}
            aria-describedby="tips-hint"
            onChange={(e) => {
              put({ tips: e.target.value });
            }}
          />
          <span id="tips-hint" className={bad?.tips === true ? 'field-error' : 'hint'}>
            {bad?.tips === true ? S.settings.tipsError : S.settings.tipsHint}
          </span>
        </div>
        <Reasons
          id="void"
          title={S.settings.voidReasons}
          rows={form.voids}
          invalid={bad?.voids === true}
          onChange={(voids) => {
            put({ voids });
          }}
        />
        <Reasons
          id="discount"
          title={S.settings.discountReasons}
          rows={form.discounts}
          invalid={bad?.discounts === true}
          onChange={(discounts) => {
            put({ discounts });
          }}
        />
      </fieldset>
      {problem !== null && (
        <p className="notice notice-error" role="alert">
          {problem.text}
        </p>
      )}
      <div className="row">
        <button type="submit" ref={saveButton} className="btn btn-primary btn-pos" disabled={busy}>
          {busy && <Spinner />}
          {S.settings.save}
        </button>
        <button
          type="button"
          className="btn btn-outline btn-pos"
          disabled={busy}
          onClick={() => {
            if (doubt) toast.error(S.settings.leftUnknown);
            onCancel();
          }}
        >
          {S.settings.cancel}
        </button>
      </div>
    </form>
  );
}
