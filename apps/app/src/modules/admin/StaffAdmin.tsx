import { useShowBranch } from '../../shell/branch';
import { type RefObject, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  isApiError,
  type LocationRef,
  newIdempotencyKey,
  type Role,
  type Staff,
} from '@tamal/api-client';
import { S, ROLE_ES } from '../../strings';
import { Icon } from '../../ui/Icon';
import { Spinner } from '../../ui/Shell';
import { SlideTabs } from '../../ui/SlideTabs';
import type { AdminContextValue } from './AdminContext';
import { checkName, dropRow, replaceRow } from './floor';
import {
  AskWrite,
  FormPanel,
  isGone,
  type Problem,
  sendEdit,
  stillUnknown,
  useShownRow,
  useWrite,
} from './FormPanel';
import {
  ConfirmArchive,
  LoadFailed,
  LocationPicker,
  type Note,
  Notes,
  useFocusKept,
  useFocusReturn,
  useServerData,
} from './kit';
import { checkPin, clearsPin, isPinTaken, peopleAt, rolesYouMayGive } from './staff';

const T = S.admin.staff;

/**
 * The two PIN inputs of a form. They are uncontrolled on purpose: a controlled input makes React
 * copy what is typed into the element's `value` attribute, where the PIN would sit in the page's
 * HTML. The PIN lives only in the inputs themselves, is read on submit and cleared after every
 * answer of the server (with no answer it stays, so the retry is the same). Never in React state, never logged.
 */
function usePinPair() {
  const pinRef = useRef<HTMLInputElement>(null);
  const againRef = useRef<HTMLInputElement>(null);
  return {
    pinRef,
    againRef,
    read: (): [string, string] => [pinRef.current?.value ?? '', againRef.current?.value ?? ''],
    clear: () => {
      if (pinRef.current !== null) pinRef.current.value = '';
      if (againRef.current !== null) againRef.current.value = '';
    },
  };
}

/**
 * A PIN typed twice, never shown: `type="password"` with `autocomplete="one-time-code"`, so the
 * browser fills in no saved password and does not offer to save the PIN as one (`off` is
 * ignored on password fields; `new-password` invites a save). `data-1p-ignore` and
 * `data-lpignore` ask 1Password and LastPass to leave it alone.
 */
function PinFields({
  id,
  label,
  pinRef,
  againRef,
  error,
  onType,
}: {
  id: string;
  label: string;
  pinRef: RefObject<HTMLInputElement | null>;
  againRef: RefObject<HTMLInputElement | null>;
  error: string | null;
  onType: () => void;
}) {
  const described = [`${id}-ph`, ...(error === null ? [] : [`${id}-pe`])].join(' ');
  const common = {
    type: 'password',
    inputMode: 'numeric',
    autoComplete: 'one-time-code',
    maxLength: 6,
    spellCheck: false,
    'data-1p-ignore': true,
    'data-lpignore': 'true',
    'aria-invalid': error !== null,
    'aria-describedby': described,
    onInput: onType,
  } as const;
  return (
    <>
      <div className="field admin-pin">
        <label htmlFor={`${id}-p`}>{label}</label>
        <input id={`${id}-p`} ref={pinRef} {...common} />
      </div>
      <div className="field admin-pin">
        <label htmlFor={`${id}-p2`}>{T.pinAgain}</label>
        <input id={`${id}-p2`} ref={againRef} {...common} />
      </div>
      <p id={`${id}-ph`} className="hint">
        {T.pinHint}
      </p>
      {error !== null && (
        <p id={`${id}-pe`} className="field-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** What a PIN pair says before anything is sent: nothing wrong, or the words to show. */
function pinProblem(pin: string, again: string): string | null {
  const checked = checkPin(pin, again);
  if (checked === 'format') return T.pinFormat;
  if (checked === 'mismatch') return T.pinMismatch;
  return null;
}

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

/**
 * A new person (name, role and an optional PIN), or one to change (name, role and places). What
 * was not touched follows what the server last said.
 */
function PersonPanel({
  admin,
  person: now,
  place,
  reload,
  onSaved,
  onGone,
  onClose,
}: {
  admin: AdminContextValue;
  /** The one to change; none for a new one. */
  person: Staff | undefined;
  place: string;
  reload: () => void;
  onSaved: (saved: Staff) => void;
  onGone: (text: string) => void;
  onClose: (unknown: boolean) => void;
}) {
  const { api, locations, onExpired, role: mine, staffId } = admin;
  const { busy, write } = useWrite(onExpired, reload, T.gone);
  // Nobody changes their own role: no roles are offered then.
  const roles = now?.id === staffId ? [] : rolesYouMayGive(mine);
  const [typed, setTyped] = useState<{ name?: string; role?: Role; places?: string[] }>({});
  const pins = usePinPair();
  /** Only whether there is one: the PIN itself is never kept. */
  const [pinTyped, setPinTyped] = useState(false);
  const [errors, setErrors] = useState<
    Partial<Record<'name' | 'places' | 'pin', string | undefined>>
  >({});
  const [problem, setProblem] = useState<Problem | null>(null);
  const [adding, setAdding] = useState(false);
  const key = useRef(newIdempotencyKey());
  const id = useId();
  const person = useShownRow(
    now,
    (a, b) =>
      a.display_name === b.display_name &&
      a.role === b.role &&
      sameIds(a.location_ids, b.location_ids),
    Object.keys(typed).length > 0,
    problem,
  );
  const was = {
    name: person?.display_name ?? '',
    role: person?.role ?? roles[0] ?? null,
    places: person?.location_ids ?? [place],
  };
  const name = typed.name ?? was.name;
  const role = typed.role ?? was.role;
  const places = typed.places ?? was.places;
  const pickPlaces = person !== undefined && locations.length > 1;
  const dirty =
    name.trim() !== was.name || role !== was.role || !sameIds(places, was.places) || pinTyped;
  const fresh = () => {
    setProblem(null);
    key.current = newIdempotencyKey(); // another request; a retry with nothing typed is the same
  };
  const put = (next: typeof typed) => {
    setTyped((now) => ({ ...now, ...next }));
    fresh();
  };

  async function send() {
    const again = problem?.lost === true;
    const pin = pins.read()[0];
    const display_name = name.trim();
    setProblem(null);
    const problemNow = await write(async () => {
      if (person === undefined) {
        if (role === null) return;
        const made = await api.call('createStaffMember', {
          body: { display_name, role, location_ids: [place], ...(pin === '' ? {} : { pin }) },
          idempotencyKey: key.current,
        });
        onSaved(made);
        return;
      }
      const path = { id: person.id };
      const body = {
        display_name,
        ...(roles.length === 0 || role === null ? {} : { role }),
        ...(sameIds(places, was.places) ? {} : { location_ids: places }),
      };
      const saved = await sendEdit(
        again,
        () => api.call('updateStaffMember', { path, body: { ...body, version: person.version } }),
        () => api.call('getStaffMember', { path }),
        (row) =>
          row.display_name === display_name &&
          row.role === role &&
          sameIds(row.location_ids, places),
      );
      onSaved(saved);
    });
    setAdding(false);
    if (problemNow === null) return;
    const failed = stillUnknown(again, problemNow);
    if (isGone(failed)) {
      onGone(failed.text);
      return;
    }
    if (!failed.lost) {
      // The PIN goes with every answer: the next try is a new request.
      pins.clear();
      setPinTyped(false);
      key.current = newIdempotencyKey();
    }
    // A form with no PIN fields shows a PIN refusal with the rest, never under a field it lacks.
    if (person === undefined && isPinTaken(failed.error)) setErrors({ pin: failed.text });
    else setProblem(failed);
  }

  function submit() {
    if (problem?.lost !== true) {
      const [pin, again] = person === undefined ? pins.read() : ['', ''];
      const pinWrong = pin !== '' || again !== '' ? pinProblem(pin, again) : null;
      const wrong = {
        ...(checkName(name).ok ? {} : { name: T.nameError }),
        ...(places.length > 0 ? {} : { places: T.placesError }),
        ...(pinWrong === null ? {} : { pin: pinWrong }),
      };
      setErrors(wrong);
      setProblem(null);
      if (Object.keys(wrong).length > 0) return;
      // Adding a place removes the PIN: say so and ask, before anything is sent.
      if (person !== undefined && clearsPin(person, places)) {
        setAdding(true);
        return;
      }
    }
    void send();
  }

  return (
    <FormPanel
      title={person === undefined ? T.add : T.edit(person.display_name)}
      button={person === undefined ? T.add : S.admin.common.save}
      dirty={dirty}
      busy={busy}
      problem={problem}
      canSave={person === undefined || dirty}
      question={
        adding && person !== undefined ? (
          <ConfirmArchive
            title={T.addPlaceTitle(person.display_name)}
            body={T.addPlaceBody}
            yes={T.addPlaceYes}
            busy={busy}
            onYes={() => void send()}
            onCancel={() => {
              setAdding(false);
            }}
          />
        ) : undefined
      }
      onSubmit={submit}
      onClose={() => {
        onClose(problem?.lost === true);
      }}
    >
      <div className="field">
        <label htmlFor={`${id}-n`}>{T.name}</label>
        <input
          id={`${id}-n`}
          value={name}
          placeholder={T.namePlaceholder}
          autoComplete="off"
          aria-invalid={errors.name !== undefined}
          aria-describedby={errors.name === undefined ? `${id}-nh` : `${id}-nh ${id}-ne`}
          onChange={(e) => {
            setErrors((now) => ({ ...now, name: undefined }));
            put({ name: e.target.value });
          }}
        />
        {errors.name !== undefined && (
          <span id={`${id}-ne`} className="field-error" role="alert">
            {errors.name}
          </span>
        )}
        <span id={`${id}-nh`} className="hint">
          {T.nameHint}
        </span>
      </div>
      {roles.length > 0 && role !== null && (
        <div className="field">
          <label htmlFor={`${id}-r`}>{T.role}</label>
          <select
            id={`${id}-r`}
            value={role}
            onChange={(e) => {
              put({ role: e.target.value as Role });
            }}
          >
            {roles.map((r) => (
              <option key={r} value={r}>
                {ROLE_ES[r]}
              </option>
            ))}
          </select>
        </div>
      )}
      {pickPlaces && (
        <Places
          options={locations}
          picked={places}
          error={errors.places}
          onPick={(next) => {
            setErrors((now) => ({ ...now, places: undefined }));
            put({ places: next });
          }}
        />
      )}
      {person === undefined && (
        <PinFields
          id={id}
          label={T.pinOptional}
          pinRef={pins.pinRef}
          againRef={pins.againRef}
          error={errors.pin ?? null}
          onType={() => {
            setErrors((now) => ({ ...now, pin: undefined }));
            setPinTyped(pins.read().some((one) => one !== ''));
            fresh();
          }}
        />
      )}
    </FormPanel>
  );
}

/** The places a person works at. */
function Places({
  options,
  picked,
  error,
  onPick,
}: {
  options: readonly LocationRef[];
  picked: readonly string[];
  error: string | undefined;
  onPick: (ids: string[]) => void;
}) {
  const id = useId();
  return (
    <fieldset className="admin-places" aria-describedby={error === undefined ? undefined : id}>
      <legend>{T.placesLabel}</legend>
      {options.map((l) => (
        <label key={l.id}>
          <input
            type="checkbox"
            checked={picked.includes(l.id)}
            onChange={(e) => {
              onPick(e.target.checked ? [...picked, l.id] : picked.filter((x) => x !== l.id));
            }}
          />
          {l.name}
        </label>
      ))}
      {error !== undefined && (
        <p id={id} className="field-error" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/** Sets or replaces one person's PIN. Write-only: nothing of the old PIN is shown. */
function PinPanel({
  admin,
  person,
  said,
  reload,
  onSaved,
  onGone,
  onClose,
}: {
  admin: AdminContextValue;
  person: Staff;
  /** Why it opened by itself: what was just saved took the PIN away. */
  said: string | undefined;
  reload: () => void;
  onSaved: () => void;
  onGone: (text: string) => void;
  onClose: (unknown: boolean) => void;
}) {
  const { api, onExpired } = admin;
  const { busy, write } = useWrite(onExpired, reload, T.gone);
  const pins = usePinPair();
  const [typed, setTyped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const id = useId();
  async function submit() {
    const [pin, repeated] = pins.read();
    const wrong = pinProblem(pin, repeated);
    setError(wrong);
    if (wrong !== null) return;
    const again = problem?.lost === true;
    setProblem(null);
    const problemNow = await write(async () => {
      await api.call('setStaffPin', { path: { id: person.id }, body: { pin } });
      onSaved();
    });
    if (problemNow === null) return; // the panel closes, and its inputs with it
    const failed = stillUnknown(again, problemNow);
    if (isGone(failed)) {
      onGone(failed.text);
      return;
    }
    setProblem(failed);
    if (failed.lost) return; // it stays typed: the same PIN goes again
    pins.clear();
    setTyped(false);
    setError(failed.text);
  }
  return (
    <FormPanel
      title={T.pinTitle(person.display_name)}
      button={T.savePin}
      dirty={typed}
      busy={busy}
      problem={problem}
      inField={error !== null}
      onSubmit={() => void submit()}
      onClose={() => {
        onClose(problem?.lost === true);
      }}
    >
      {said !== undefined && (
        <p className="notice notice-ok" role="status">
          {said}
        </p>
      )}
      <PinFields
        id={id}
        label={T.pinNew}
        pinRef={pins.pinRef}
        againRef={pins.againRef}
        error={error}
        onType={() => {
          setError(null);
          setProblem(null);
          setTyped(pins.read().some((one) => one !== ''));
        }}
      />
    </FormPanel>
  );
}

type Panel =
  { what: 'person'; person: Staff | null } | { what: 'pin'; person: Staff; said?: string };

/**
 * The team of one location (contract 3, "Staff and devices"): add a person with a role and a
 * PIN, change the name or the role, set or replace the PIN, and deactivate. What an account may
 * do follows its role (`staff.ts`); the API checks it again. The PIN goes only to the API.
 */
export function StaffAdmin({ admin }: { admin: AdminContextValue }) {
  const { api, locations, onExpired, role: mine, staffId } = admin;
  const [place, setPlace] = useState(locations[0]?.id ?? '');
  useShowBranch(locations.find((l) => l.id === place)?.name);
  const [note, setNote] = useState<Note | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  /** The person asked about before they are given up. */
  const [asking, setAsking] = useState<string | null>(null);
  const [view, setView] = useState<'active' | 'inactive'>('active');
  const root = useRef<HTMLDivElement>(null);
  const {
    data: staff,
    failed,
    reload,
    change,
  } = useServerData<Staff[]>(
    () => api.listAll('listStaff', { query: { include_inactive: true } }),
    api,
    onExpired,
    T.loadError,
  );
  const { busy, write } = useWrite(onExpired, reload, T.gone);
  const [leaving, setLeaving] = useState(false);
  const off = busy || leaving;
  const focusBack = useFocusReturn(asking, root);
  useFocusKept(
    panel === null ? null : `${panel.what === 'pin' ? 'pin' : 'edit'}-${panel.person?.id ?? 'new'}`,
    root,
  );

  if (place === '') return <p className="notice">{S.admin.common.noPlace}</p>;

  const shown = peopleAt(staff ?? [], place, view);
  const giveable = rolesYouMayGive(mine);
  const open = (what: Panel) => () => {
    setNote(null);
    setAsking(null);
    setPanel(what);
  };
  const gone = (text: string) => {
    setNote({ text, tone: 'error' });
    setPanel(null);
    setAsking(null);
    root.current?.focus();
  };
  const unknown = (text: string) => {
    setNote({ text, tone: 'error' });
    reload();
  };
  const closed = (text: string) => (lost: boolean) => {
    setPanel(null);
    if (lost) unknown(text);
  };
  /** As the list has them now; one who left the list keeps the panel, and the save says so. */
  const now = (person: Staff) => staff?.find((p) => p.id === person.id) ?? person;

  const saved = (before: Staff | null, after: Staff) => {
    change((rows) => replaceRow(rows, after));
    setPanel(null);
    if (before === null) toast.success(T.added(after.display_name));
    else if (!before.has_pin || after.has_pin) toast.success(T.saved(after.display_name));
    // The API removed the PIN (a place was added): ask for the new one now.
    else if (after.location_ids.includes(place))
      setPanel({ what: 'pin', person: after, said: T.savedNoPin(after.display_name) });
    // The PIN went too, but the person left this list: say where the new one is set.
    else
      setNote({
        text: T.savedMovedNoPin(after.display_name, after.location_ids.length),
        tone: 'ok',
      });
  };

  const pinSaved = async (person: Staff) => {
    toast.success(T.pinSaved(person.display_name));
    setPanel(null);
    // The PIN changed the row's version: read it again, so a later edit is not refused.
    try {
      const fresh = await api.call('getStaffMember', { path: { id: person.id } });
      change((rows) => replaceRow(rows, fresh));
    } catch (error) {
      if (isApiError(error) && error.status === 401) onExpired();
      else reload();
    }
  };

  const reactivate = async (person: Staff) => {
    setNote(null);
    const problem = await write(
      async () => {
        const back = await api.call('updateStaffMember', {
          path: { id: person.id },
          body: { is_active: true, version: person.version },
        });
        change((rows) => replaceRow(rows, back));
        // The old PIN is gone: the new one is asked for right away, among the active people.
        setView('active');
        setPanel({ what: 'pin', person: back, said: T.reactivated(back.display_name) });
      },
      { reload: true },
    );
    if (problem !== null) setNote({ text: problem.text, tone: 'error' });
  };

  const deactivate = async (person: Staff) => {
    await api.call('archiveStaffMember', { path: { id: person.id } });
    change((rows) => dropRow(rows, person.id));
    toast.success(T.deactivated(person.display_name));
    focusBack(`deactivate-${person.id}`);
    setAsking(null);
  };

  const list =
    shown.length === 0 ? (
      <p className="lead">{view === 'active' ? T.empty : T.emptyInactive}</p>
    ) : (
      <ul className="tablet-list" aria-label={T.list}>
        {shown.map((p) => {
          const self = p.id === staffId;
          return (
            <li key={p.id} className="tablet-row">
              <div className="tablet-what">
                <p className="tablet-name">
                  {p.display_name}
                  {self && (
                    <>
                      {' '}
                      <span className="tablet-new">{T.you}</span>
                    </>
                  )}
                </p>
                <p className="tablet-meta staff-meta">
                  <span>{ROLE_ES[p.role]}</span>
                  {!p.is_active ? (
                    <span>{T.inactiveChip}</span>
                  ) : (
                    <span className={p.has_pin ? undefined : 'chip chip-warn'}>
                      {p.has_pin ? T.withPin : T.noPin}
                    </span>
                  )}
                </p>
                {p.is_active && !p.has_pin && <p className="tablet-meta">{T.noPinNote}</p>}
                {!p.editable && !self && <p className="tablet-meta">{T.notYours}</p>}
              </div>
              {p.editable && !p.is_active && (
                <div className="admin-actions">
                  <button
                    type="button"
                    className="btn btn-outline"
                    aria-label={T.reactivate(p.display_name)}
                    disabled={off}
                    onClick={() => void reactivate(p)}
                  >
                    {T.reactivateWord}
                  </button>
                </div>
              )}
              {p.editable && p.is_active && asking !== p.id && (
                <div className="admin-actions">
                  <button
                    type="button"
                    id={`pin-${p.id}`}
                    className={p.has_pin ? 'btn btn-outline' : 'btn btn-primary'}
                    aria-label={p.has_pin ? T.changePin(p.display_name) : T.setPin(p.display_name)}
                    disabled={off}
                    onClick={open({ what: 'pin', person: p })}
                  >
                    {p.has_pin ? T.changePinWord : T.setPinWord}
                  </button>
                  <button
                    type="button"
                    id={`edit-${p.id}`}
                    className="btn btn-outline"
                    aria-label={T.edit(p.display_name)}
                    disabled={off}
                    onClick={open({ what: 'person', person: p })}
                  >
                    {S.admin.common.editWord}
                  </button>
                  {!self && (
                    <button
                      type="button"
                      id={`deactivate-${p.id}`}
                      className="btn btn-outline"
                      aria-label={T.deactivate(p.display_name)}
                      disabled={off}
                      onClick={() => {
                        setNote(null);
                        setAsking(p.id);
                      }}
                    >
                      {T.deactivateWord}
                    </button>
                  )}
                </div>
              )}
              {asking === p.id && (
                <AskWrite
                  title={T.deactivateTitle(p.display_name)}
                  body={T.deactivateBody}
                  yes={T.deactivateYes}
                  gone={T.gone}
                  call={() => deactivate(p)}
                  onExpired={onExpired}
                  reload={reload}
                  onBusy={setLeaving}
                  onUnknown={() => {
                    unknown(S.admin.common.leftUnknown);
                  }}
                  onGone={gone}
                  onCancel={() => {
                    focusBack(`deactivate-${p.id}`);
                    setAsking(null);
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
    );

  return (
    <div className="stack admin-screen" ref={root} tabIndex={-1}>
      <div className="admin-bar">
        <LocationPicker
          locations={locations}
          value={place}
          disabled={off}
          onChange={(id) => {
            setPlace(id);
            setNote(null);
            setAsking(null);
          }}
        />
        {staff !== null && giveable.length > 0 && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={off}
            onClick={open({ what: 'person', person: null })}
          >
            <Icon name="plus" />
            {T.add}
          </button>
        )}
      </div>
      <SlideTabs
        label={T.viewLabel}
        options={[
          { value: 'active', label: T.viewActive },
          { value: 'inactive', label: T.viewInactive },
        ]}
        value={view}
        onChange={(next) => {
          if (off) return;
          setView(next);
          if (next === 'inactive') reload(); // who was just given up is there
          setNote(null);
          setAsking(null);
        }}
      >
        <div className="stack">
          <Notes note={note} />
          <LoadFailed failed={failed} onRetry={reload} />
          {staff !== null
            ? list
            : failed === null && (
                <p className="progress">
                  <Spinner />
                  {T.loading}
                </p>
              )}
        </div>
      </SlideTabs>
      {panel?.what === 'person' && (
        <PersonPanel
          admin={admin}
          person={panel.person === null ? undefined : now(panel.person)}
          place={place}
          reload={reload}
          onSaved={(after) => {
            saved(panel.person === null ? null : now(panel.person), after);
          }}
          onGone={gone}
          onClose={closed(S.admin.common.leftUnknown)}
        />
      )}
      {panel?.what === 'pin' && (
        <PinPanel
          admin={admin}
          person={now(panel.person)}
          said={panel.said}
          reload={reload}
          onSaved={() => void pinSaved(panel.person)}
          onGone={gone}
          onClose={closed(T.pinUnknown(panel.person.display_name))}
        />
      )}
    </div>
  );
}
