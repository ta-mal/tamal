import {
  type InputHTMLAttributes,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';
import {
  type ApiClient,
  type BaseUnit,
  type Ingredient,
  isApiError,
  type LocationRef,
  newIdempotencyKey,
  roleHasPermission,
} from '@tamal/api-client';
import { Icon } from '../../../ui/Icon';
import { Spinner } from '../../../ui/Shell';
import type { AdminContextValue } from '../../admin/AdminContext';
import { noAnswer } from '../../admin/menuForm';
import { Sheet } from '../../pos/floor/FloorSheet';
import { INVENTORY_ES as T } from './inventoryStrings';
import {
  big,
  bigCost,
  haveText,
  type Item,
  levelOf,
  type Margin,
  matches,
  plainNumber,
} from './rules';

/** What Inventario needs, whoever opens it: the manager's account or a PIN tablet. */
export interface InventoryAccess {
  api: ApiClient;
  locations: readonly LocationRef[];
  /** The sign-in behind `api` ended (`401`). A stable function. */
  onExpired: () => void;
  /** Movements and recipes carry costs (`costing.read`). */
  canSeeCosts: boolean;
  /** `inventory.write`: counts, ingredients and recipes. */
  canWrite: boolean;
  /** `inventory.waste`. */
  canWaste: boolean;
  /** `purchasing.write`: goods in. */
  canReceive: boolean;
  /** `purchasing.read`: what was ordered and bought. */
  canOrder: boolean;
  /** `finance.write`: a line of an invoice can be saved as an expense. */
  canSpend: boolean;
}

/** What a signed-in account can do here. */
export const accessOf = (admin: AdminContextValue): InventoryAccess => ({
  api: admin.api,
  locations: admin.locations,
  onExpired: admin.onExpired,
  canSeeCosts: roleHasPermission(admin.role, 'costing.read'),
  canWrite: roleHasPermission(admin.role, 'inventory.write'),
  canWaste: roleHasPermission(admin.role, 'inventory.waste'),
  canReceive: roleHasPermission(admin.role, 'purchasing.write'),
  canOrder: roleHasPermission(admin.role, 'purchasing.read'),
  canSpend: roleHasPermission(admin.role, 'finance.write'),
});

/** Somebody else changed what is about to be saved: nothing is sent, and the person looks first. */
export class Changed extends Error {
  override name = 'Changed';
}

export const said = (error: unknown) => {
  if (error instanceof Changed) return error.message;
  return isApiError(error) && !error.unreachable ? error.messageEs : T.errores.guardar;
};

export { noAnswer };
/** The API itself answered this, not a proxy in front of it while it is away. */
export const answered = (error: unknown, ...statuses: number[]) =>
  isApiError(error) && error.code !== 'bad_response' && statuses.includes(error.status);
/** The server read this very request and refused it: an earlier try of it was not stored, or its
 * key would have answered. */
export const refused = (error: unknown) => answered(error, 404, 409, 422);

/** What a section of the module gets. */
export interface SectionProps {
  access: InventoryAccess;
  place: string;
  /** The module's sections: the title of the page. */
  tabs: ReactNode;
  picker: ReactNode;
  /** What another screen asked to open here: an ingredient, a recipe or a count. */
  asked: string | null;
}

/** One save at a time: a double tap saves once, and a failure keeps what was typed. `run` closes
 * the window itself, so after it works no other save starts; 'stay' is something to correct. */
export function useSave(onExpired: () => void) {
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const busy = useRef(false);
  const save = (run: () => Promise<unknown>) => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setFailure(null);
    const end = () => {
      busy.current = false;
      setSaving(false);
    };
    run().then(
      (left) => {
        if (left === 'stay') end();
      },
      (error: unknown) => {
        end();
        if (isApiError(error) && error.status === 401) onExpired();
        else setFailure(said(error));
      },
    );
  };
  const forget = useCallback(() => {
    setFailure(null);
  }, []);
  return { saving, failure, save, forget };
}

/**
 * One create that the server stores once. While it has no answer (`doubt`) nothing it says may
 * change: the next `send` repeats that same request with its key, whatever it is given.
 * `check` reads again what another person can have changed, and throws `Changed`; a request that
 * may be stored already goes again without it.
 */
// shortcut: between `check` and the write somebody else can still get in; closing that needs the
// server to take what the person was looking at (the received or ordered amounts) and refuse.
export function useSendOnce(onExpired: () => void, noAnswerText = T.errores.sinRespuesta) {
  const { saving, failure, save, forget } = useSave(onExpired);
  const [doubt, setDoubt] = useState(false);
  const sent = useRef<((key: string) => Promise<() => 'stay' | undefined>) | null>(null);
  const key = useRef(newIdempotencyKey());
  const settle = () => {
    sent.current = null;
    key.current = newIdempotencyKey();
    setDoubt(false);
  };
  const send = <R,>(
    request: (key: string) => Promise<R>,
    then: (made: R) => 'stay' | undefined,
    check?: () => Promise<void>,
  ) => {
    save(async () => {
      if (sent.current === null) await check?.();
      sent.current ??= async (k) => {
        const made = await request(k);
        return () => then(made);
      };
      let done;
      try {
        done = await sent.current(key.current);
      } catch (error) {
        if (noAnswer(error)) setDoubt(true);
        else if (!doubt || refused(error)) settle();
        throw error;
      }
      settle();
      return done();
    });
  };
  /** What is on screen is about something else now. */
  const start = () => {
    settle();
    forget();
  };
  return { saving, failure: doubt ? noAnswerText : failure, doubt, send, forget: start };
}

/** The notice that can undo each thing. */
const undoing = new Map<string, { shown?: string | number }>();
/** Nothing undoes these from a notice any more. */
export function dropUndo(...ids: string[]) {
  for (const id of ids) {
    const notice = undoing.get(id);
    undoing.delete(id);
    if (notice?.shown !== undefined) toast.dismiss(notice.shown);
  }
}

/** "Merma guardada…" with Deshacer. `after` reads the page again, also when it is not known whether
 * it was undone, or it already was. `ids`: of what it undoes; a newer notice of any of them takes
 * its place, because undoing the older one would now undo it under the newer. */
export function sayWithUndo(
  text: string,
  done: string,
  undo: () => Promise<unknown>,
  after: () => void,
  ...ids: string[]
) {
  const run = async () => {
    try {
      await undo();
      toast.success(done);
    } catch (error) {
      if (noAnswer(error)) {
        const last = ids.every((id) => undoing.get(id) === notice);
        notice.shown = toast.error(T.errores.deshacerSinRespuesta, last ? options : {});
      } else toast.error(answered(error, 404) ? T.errores.yaDeshecho : said(error));
    }
    after();
  };
  const options = {
    duration: 7000,
    action: {
      label: T.shell.deshacer,
      onClick: () => {
        void run();
      },
    },
  };
  dropUndo(...ids);
  const notice: { shown?: string | number } = { shown: toast.success(text, options) };
  for (const id of ids) undoing.set(id, notice);
}

/** A window with a form: Enter saves, Escape closes, and closing with something typed asks. */
export function FormSheet({
  title,
  onClose,
  dirty = false,
  onSubmit,
  main,
  second,
  saving = false,
  failure = null,
  children,
}: {
  title: string;
  onClose: () => void;
  dirty?: boolean;
  onSubmit?: () => void;
  /** The words of its button; left out, the window only shows. */
  main?: string;
  second?: ReactNode;
  saving?: boolean;
  failure?: string | null;
  children: ReactNode;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [ask, setAsk] = useState(false);
  const close = () => {
    if (saving) return;
    if (ask) setAsk(false);
    else if (dirty) setAsk(true);
    else onClose();
  };
  useEffect(() => {
    // on a phone the keyboard would cover the list
    if (window.matchMedia('(min-width: 720px)').matches) {
      form.current?.querySelector<HTMLElement>('[data-first]')?.focus();
    }
  }, []);
  useEffect(() => {
    // in a long form it would come up out of sight
    if (failure !== null) {
      form.current?.querySelector('.notice-error')?.scrollIntoView({ block: 'nearest' });
    }
  }, [failure]);
  const footer = ask ? (
    <div className="inv-ask" role="group" aria-label={T.avisos.salirTitulo}>
      <p role="alert">
        <b>{T.avisos.salirTitulo}</b> {T.avisos.salirTexto}
      </p>
      <button type="button" className="btn btn-outline" onClick={onClose}>
        {T.avisos.salir}
      </button>
      <button
        type="button"
        autoFocus
        className="btn btn-primary"
        onClick={() => {
          setAsk(false);
        }}
      >
        {T.avisos.quedarse}
      </button>
    </div>
  ) : main === undefined && second === undefined ? undefined : (
    <>
      {second}
      {main !== undefined && (
        <button type="submit" form={id} className="btn btn-primary" disabled={saving}>
          {saving && <Spinner />}
          {saving ? T.shell.guardando : main}
        </button>
      )}
    </>
  );
  return (
    <div
      className="inv-sheet"
      onKeyDown={(e) => {
        // A second Escape in a row closes a <dialog> without asking the page: never let it.
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
    >
      <Sheet title={title} onClose={close} footer={footer}>
        <form
          id={id}
          ref={form}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (ask) return;
            onSubmit?.();
            requestAnimationFrame(() => {
              form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus();
            });
          }}
        >
          {children}
          {failure !== null && (
            <p className="notice notice-error" role="alert">
              {failure}
            </p>
          )}
        </form>
      </Sheet>
    </div>
  );
}

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>;

export function Find({
  value,
  onChange,
  label,
  ...rest
}: InputProps & { value: string; onChange: (text: string) => void; label: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="inv-find">
      <Icon name="search" />
      <input
        ref={input}
        type="search"
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
        {...rest}
      />
      {value !== '' && (
        <button
          type="button"
          className="inv-x"
          aria-label={T.vacios.borrarBusqueda}
          onClick={() => {
            onChange('');
            input.current?.focus();
          }}
        >
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}

const TYPED = { 2: /^\d{0,9}(\.\d{0,2})?$/, 6: /^\d{0,9}(\.\d{0,6})?$/ };

/** A number as it is typed: `onValue` gets it plain ("1,500" is 1500, "0,5" is 0.5). */
export function Num({
  value,
  onValue,
  label,
  invalid = false,
  places = 6,
  ...rest
}: InputProps & {
  value: string;
  onValue: (text: string) => void;
  label: string;
  invalid?: boolean;
  places?: 2 | 6;
}) {
  const [typed, setTyped] = useState(value);
  return (
    <input
      className="inv-num"
      inputMode="decimal"
      autoComplete="off"
      aria-label={label}
      aria-invalid={invalid}
      value={plainNumber(typed) === value ? typed : value}
      onFocus={(e) => {
        e.target.select();
      }}
      onChange={(e) => {
        const text = plainNumber(e.target.value);
        if (!TYPED[places].test(text)) return;
        setTyped(e.target.value);
        onValue(text);
      }}
      {...rest}
    />
  );
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="inv-field">
      <span className="inv-label">{label}</span>
      {children}
      {error !== undefined ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : (
        hint !== undefined && <p className="hint">{hint}</p>
      )}
    </div>
  );
}

/** A few options, all in sight. */
export function Pick<V extends string>({
  label,
  options,
  value,
  onChange,
  invalid = false,
}: {
  label: string;
  options: readonly (readonly [V, string])[];
  value: V | null;
  onChange: (value: V) => void;
  invalid?: boolean;
}) {
  const name = useId();
  return (
    <div className="inv-pick" role="radiogroup" aria-label={label}>
      {options.map(([v, text], n) => (
        <label key={v}>
          <input
            type="radio"
            name={name}
            aria-invalid={n === 0 && invalid ? true : undefined}
            checked={v === value}
            onChange={() => {
              onChange(v);
            }}
          />
          <span>{text}</span>
        </label>
      ))}
    </div>
  );
}

/** A quantity and its unit. */
export function Amount({
  label,
  units,
  unit,
  onUnit,
  value,
  onValue,
  invalid,
}: {
  label: string;
  units: readonly string[];
  unit: string;
  onUnit: (unit: string) => void;
  value: string;
  onValue: (text: string) => void;
  invalid: boolean;
}) {
  // it appears when something is chosen: the next thing to write is how much
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector('input')?.focus();
  }, []);
  return (
    <div className="inv-amount" ref={box}>
      <Num label={`${label} ${unit}`} value={value} onValue={onValue} invalid={invalid} />
      {units.length > 1 ? (
        <Pick
          label={T.insumo.unidad}
          options={units.map((u) => [u, u] as const)}
          value={unit}
          onChange={onUnit}
        />
      ) : (
        <span className="inv-unit-name">{unit}</span>
      )}
    </div>
  );
}

export interface Choice {
  id: string;
  name: string;
  /** Beside the name: what there is, or what kind of thing it is. */
  detail?: string;
}

/** Which one: write a few letters, touch it. */
export function Choose({
  label,
  find,
  choices,
  chosen,
  onPick,
  error,
  waits = false,
}: {
  label: string;
  find: string;
  choices: readonly Choice[];
  chosen: Choice | null;
  onPick: (id: string | null) => void;
  error: string | undefined;
  /** The options wait for the first letter: there are several of these on the page. */
  waits?: boolean;
}) {
  const [text, setText] = useState('');
  if (chosen !== null) {
    return (
      <Field label={label}>
        <button
          type="button"
          className="inv-chosen"
          aria-label={T.a11y.cambiarInsumo(chosen.name)}
          onClick={() => {
            onPick(null);
          }}
        >
          <b>{chosen.name}</b>
          <Icon name="close" />
        </button>
      </Field>
    );
  }
  const found = choices.filter((c) => matches(c.name, text));
  return (
    <Field label={label} error={error}>
      <Find
        data-first=""
        aria-invalid={error !== undefined}
        label={find}
        value={text}
        onChange={setText}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          if (text !== '' && found.length === 1) onPick(found[0]?.id ?? null);
        }}
      />
      <span className="sr-only" role="status">
        {text === '' ? '' : T.a11y.resultados(found.length)}
      </span>
      {waits && text === '' ? null : found.length > 0 ? (
        <ul className="inv-options">
          {found.slice(0, 5).map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => {
                  onPick(c.id);
                }}
              >
                {c.name}
                {c.detail !== undefined && <span className="mono">{c.detail}</span>}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        text !== '' && <p className="hint">{T.vacios.sinResultados(text)}</p>
      )}
    </Field>
  );
}

/** The word of what needs attention; nothing when there is enough. */
export function Mark({ item }: { item: Item }) {
  const level = levelOf(item);
  const gone = item.have === 0n;
  if (level === 'ok' && !gone) return null;
  const word = gone || level === 'ok' ? T.insumos.seAcabo : T.insumos.filtros[level];
  return <span className={`inv-badge is-${gone ? 'under' : level}`}>{word}</span>;
}

/** A figure with its unit in grey, each in its own column. Null is none. */
export function Qty({
  value,
  unit,
  main = false,
}: {
  value: bigint | null;
  unit: BaseUnit;
  /** The figure that matters of its row. */
  main?: boolean;
}) {
  const [figure, name] = (value === null ? '—' : haveText(value, unit)).split(' ');
  return (
    <span className={`inv-figure mono${main ? ' is-main' : ''}`}>
      <b>{figure}</b> <i>{name}</i>
    </span>
  );
}

const DAY = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export const before = (date: string, days: number) =>
  new Date(Date.parse(`${date}T12:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
/** "19 dic" */
export const dateText = (date: string): string =>
  DAY.format(new Date(`${date}T12:00:00Z`)).replace('.', '');
/** "Hoy", "Ayer" or the date. */
export function dayText(date: string, today: string): string {
  if (date === today) return T.insumo.hoy;
  if (date === before(today, 1)) return T.insumo.ayer;
  return dateText(date);
}

export const costText = (i: Ingredient): string =>
  i.current_cost == null
    ? T.insumos.sinCosto
    : T.insumos.costoPor(bigCost(i.current_cost, i.base_unit), big(i.base_unit));

export function MarginText({ margin }: { margin: Margin }) {
  const { pct, goal, reaches } = margin;
  return (
    <span className={reaches ? 'inv-margin' : 'inv-margin is-under'}>
      <span className="sr-only">{T.a11y.margen(pct, goal, reaches)}</span>
      <b className="mono" aria-hidden="true">
        {pct}
      </b>
      <small aria-hidden="true">{T.recetas.meta(goal)}</small>
    </span>
  );
}

/** While a list loads, or when it could not. */
export function Loading({ failed, reload }: { failed: string | null; reload: () => void }) {
  if (failed === null) {
    return (
      <p className="progress">
        <Spinner />
        {T.shell.cargando}
      </p>
    );
  }
  return (
    <div className="stack">
      <p className="notice notice-error" role="alert">
        {failed}
      </p>
      <button type="button" className="btn btn-outline" onClick={reload}>
        {T.shell.reintentar}
      </button>
    </div>
  );
}
