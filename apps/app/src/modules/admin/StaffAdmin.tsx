import { useShowBranch } from '../../shell/branch';
import { type RefObject, useEffect, useId, useRef, useState } from 'react';
import {
  isApiError,
  type LocationRef,
  newIdempotencyKey,
  type Role,
  type Staff,
} from '@tamal/api-client';
import { S, ROLE_ES } from '../../strings';
import { Spinner } from '../../ui/Shell';
import type { AdminContextValue } from './AdminContext';
import { checkName, dropRow, replaceRow } from './floor';
import {
  ConfirmArchive,
  EscForm,
  LocationPicker,
  type Note,
  Notes,
  useFocusReturn,
  useRunner,
  useServerData,
} from './kit';
import { checkPin, clearsPin, isPinTaken, peopleAt, rolesYouMayGive } from './staff';

const T = S.admin.staff;

/** Why a write failed: its words, whether they are about the PIN, and whether to keep the PIN typed. */
interface Problem {
  text: string;
  pin: boolean;
  /** No answer came (offline): the PIN stays typed, so a retry is the same request. */
  keepPin: boolean;
  /** The person is gone or changed meanwhile (404, 409 other than a PIN taken). */
  stale: boolean;
}

/**
 * The two PIN inputs of a form. They are uncontrolled on purpose: a controlled input makes React
 * copy what is typed into the element's `value` attribute, where the PIN would sit in the page's
 * HTML. The PIN lives only in the inputs themselves, is read on submit and cleared after every
 * answer of the server. Never in React state, never logged.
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
  focus,
  onType,
}: {
  id: string;
  label: string;
  pinRef: RefObject<HTMLInputElement | null>;
  againRef: RefObject<HTMLInputElement | null>;
  error: string | null;
  focus?: boolean;
  onType: () => void;
}) {
  useEffect(() => {
    if (focus === true) pinRef.current?.focus();
  }, [focus, pinRef]);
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
      <p id={`${id}-ph`} className="hint admin-error">
        {T.pinHint}
      </p>
      {error !== null && (
        <p id={`${id}-pe`} className="field-error admin-error" role="alert">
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

/** A person's name and role; on a create, also an optional PIN. */
function PersonForm({
  formLabel,
  initial,
  roles,
  places,
  withPin,
  button,
  focus,
  busy,
  onSubmit,
  onCancel,
}: {
  formLabel: string;
  initial: { name: string; role: Role | null };
  /** The places to choose from, and the ones picked now; absent: the form does not change them. */
  places?: { options: readonly LocationRef[]; picked: readonly string[] };
  /** The roles to offer; empty for a row whose role this account does not change (its own). */
  roles: readonly Role[];
  withPin: boolean;
  button: string;
  focus?: boolean;
  busy: boolean;
  /** `key` is for a create: the same until a field changes, so a retry is the same request. */
  onSubmit: (
    name: string,
    role: Role | null,
    pin: string | null,
    key: string,
    places: string[] | null,
  ) => Promise<Problem | null>;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(initial.name);
  const [picked, setPicked] = useState<string[]>([...(places?.picked ?? [])]);
  const [placesError, setPlacesError] = useState<string | null>(null);
  const [role, setRole] = useState<Role | null>(initial.role ?? roles[0] ?? null);
  const pins = usePinPair();
  const [nameError, setNameError] = useState<string | null>(null);
  const [pinError, setPinError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const key = useRef(newIdempotencyKey());
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus === true) input.current?.focus();
  }, [focus]);
  const fresh = () => {
    key.current = newIdempotencyKey();
    setFormError(null);
  };

  async function submit() {
    const checked = checkName(name);
    const [pin, again] = withPin ? pins.read() : ['', ''];
    const pinWrong = pin !== '' || again !== '' ? pinProblem(pin, again) : null;
    setNameError(checked.ok ? null : T.nameError);
    setPinError(pinWrong);
    setFormError(null);
    const noPlace = places !== undefined && picked.length === 0;
    setPlacesError(noPlace ? T.placesError : null);
    if (!checked.ok || pinWrong !== null || noPlace) return;
    const problem = await onSubmit(
      checked.value,
      role,
      pin === '' ? null : pin,
      key.current,
      places === undefined ? null : picked,
    );
    if (problem === null) {
      pins.clear();
      if (initial.name === '') {
        setName('');
        key.current = newIdempotencyKey();
      }
      return;
    }
    if (!problem.keepPin) {
      pins.clear();
      // The PIN is gone from the form: the next try is a new request.
      key.current = newIdempotencyKey();
    }
    // A form with no PIN fields shows a PIN refusal with the rest, never under a field it lacks.
    if (problem.pin && withPin) setPinError(problem.text);
    else setFormError(problem.text);
  }

  return (
    <EscForm
      label={formLabel}
      className="admin-form"
      busy={busy}
      onSubmit={() => void submit()}
      {...(onCancel === undefined ? {} : { onCancel })}
    >
      <div className="field admin-grow">
        <label htmlFor={`${id}-n`}>{T.name}</label>
        <input
          id={`${id}-n`}
          ref={input}
          value={name}
          placeholder={T.namePlaceholder}
          autoComplete="off"
          aria-invalid={nameError !== null}
          aria-describedby={nameError === null ? `${id}-nh` : `${id}-nh ${id}-ne`}
          onChange={(e) => {
            setName(e.target.value);
            setNameError(null);
            fresh();
          }}
        />
        {nameError !== null && (
          <span id={`${id}-ne`} className="field-error">
            {nameError}
          </span>
        )}
      </div>
      {roles.length > 0 && role !== null && (
        <div className="field admin-role">
          <label htmlFor={`${id}-r`}>{T.role}</label>
          <select
            id={`${id}-r`}
            value={role}
            onChange={(e) => {
              setRole(e.target.value as Role);
              fresh();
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
      <p id={`${id}-nh`} className="hint admin-error">
        {T.nameHint}
      </p>
      {places !== undefined && (
        <fieldset
          className="admin-places"
          aria-describedby={placesError === null ? undefined : `${id}-xe`}
        >
          <legend>{T.placesLabel}</legend>
          {places.options.map((l) => (
            <label key={l.id}>
              <input
                type="checkbox"
                checked={picked.includes(l.id)}
                onChange={(e) => {
                  setPicked((now) =>
                    e.target.checked ? [...now, l.id] : now.filter((x) => x !== l.id),
                  );
                  setPlacesError(null);
                  fresh();
                }}
              />
              {l.name}
            </label>
          ))}
          {placesError !== null && (
            <p id={`${id}-xe`} className="field-error admin-error" role="alert">
              {placesError}
            </p>
          )}
        </fieldset>
      )}
      {withPin && (
        <PinFields
          id={id}
          label={T.pinOptional}
          pinRef={pins.pinRef}
          againRef={pins.againRef}
          error={pinError}
          onType={() => {
            setPinError(null);
            fresh();
          }}
        />
      )}
      {formError !== null && (
        <p className="field-error admin-error" role="alert">
          {formError}
        </p>
      )}
      <div className="row">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy && <Spinner />}
          {button}
        </button>
        {onCancel !== undefined && (
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onCancel}>
            {S.admin.common.cancel}
          </button>
        )}
      </div>
    </EscForm>
  );
}

/** Sets or replaces one person's PIN. Write-only: nothing of the old PIN is shown. */
function PinForm({
  person,
  busy,
  onSubmit,
  onCancel,
}: {
  person: Staff;
  busy: boolean;
  onSubmit: (pin: string) => Promise<Problem | null>;
  onCancel: () => void;
}) {
  const pins = usePinPair();
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  async function submit() {
    const [pin, again] = pins.read();
    const wrong = pinProblem(pin, again);
    setError(wrong);
    if (wrong !== null) return;
    const problem = await onSubmit(pin);
    if (problem === null) return; // the form closes, and its inputs with it
    if (!problem.keepPin) pins.clear();
    setError(problem.text);
  }
  return (
    <EscForm
      label={T.pinTitle(person.display_name)}
      className="admin-form"
      busy={busy}
      onSubmit={() => void submit()}
      onCancel={onCancel}
    >
      <PinFields
        id={id}
        label={T.pinNew}
        pinRef={pins.pinRef}
        againRef={pins.againRef}
        error={error}
        focus
        onType={() => {
          setError(null);
        }}
      />
      <div className="row">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy && <Spinner />}
          {T.savePin}
        </button>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onCancel}>
          {S.admin.common.cancel}
        </button>
      </div>
    </EscForm>
  );
}

type Open = { what: 'edit' | 'pin' | 'deactivate' | 'places'; id: string } | null;

/** An edit waiting for the manager's yes: it would remove the person's PIN (adds a place). */
interface Pending {
  id: string;
  name: string;
  role: Role | null;
  places: string[];
}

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
  const [open, setOpen] = useState<Open>(null);
  const [view, setView] = useState<'active' | 'inactive'>('active');
  const [pending, setPending] = useState<Pending | null>(null);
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
  const { busy, run } = useRunner(onExpired, reload, T.gone);
  const focusBack = useFocusReturn(open === null ? null : `${open.what}-${open.id}`, root);

  if (place === '') return <p className="notice">{S.admin.common.noPlace}</p>;

  const shown = peopleAt(staff ?? [], place, view);
  const giveable = rolesYouMayGive(mine);
  const say = (text: string) => {
    setNote({ text, tone: 'ok' });
  };
  const close = (button?: string) => {
    if (button !== undefined) focusBack(button);
    setPending(null);
    setOpen(null);
  };

  /** Runs a write; on failure, says why, and whether it was about the PIN. */
  async function attempt(call: () => Promise<void>): Promise<Problem | null> {
    setNote(null);
    const seen: { error: unknown } = { error: null };
    const text = await run(async () => {
      try {
        await call();
      } catch (error) {
        seen.error = error;
        throw error;
      }
    });
    if (text === null) return null;
    const offline = isApiError(seen.error) && seen.error.unreachable;
    const pin = isPinTaken(seen.error);
    // Gone or changed meanwhile (the list is being read again): not a problem of what was typed.
    const stale =
      !pin && isApiError(seen.error) && (seen.error.status === 404 || seen.error.status === 409);
    return { text, pin, keepPin: offline, stale };
  }

  /**
   * A write from a row's open form. When the person is gone or changed meanwhile, the list is
   * read again and the row may leave it: the words go to the screen, the form closes and focus
   * goes to the screen, instead of vanishing with the row.
   */
  async function fromRow(call: () => Promise<void>): Promise<Problem | null> {
    const problem = await attempt(call);
    if (!problem?.stale) return problem;
    setNote({ text: problem.text, tone: 'error' });
    setPending(null);
    setOpen(null);
    root.current?.focus();
    return null;
  }

  const add = (name: string, role: Role | null, pin: string | null, key: string) =>
    attempt(async () => {
      if (role === null) return;
      const made = await api.call('createStaffMember', {
        body: {
          display_name: name,
          role,
          location_ids: [place],
          ...(pin === null ? {} : { pin }),
        },
        idempotencyKey: key,
      });
      change((rows) => replaceRow(rows, made));
      say(T.added(made.display_name));
    });

  /** Saves an edit. Places are sent only when they changed. */
  const save = (person: Staff, name: string, role: Role | null, places: string[] | null) =>
    fromRow(async () => {
      const saved = await api.call('updateStaffMember', {
        path: { id: person.id },
        body: {
          display_name: name,
          ...(role === null ? {} : { role }),
          ...(places === null ? {} : { location_ids: places }),
          version: person.version,
        },
      });
      change((rows) => replaceRow(rows, saved));
      if (person.has_pin && !saved.has_pin && saved.location_ids.includes(place)) {
        // The API removed the PIN (a place was added): ask for the new one now.
        say(T.savedNoPin(saved.display_name));
        setPending(null);
        setOpen({ what: 'pin', id: person.id });
      } else if (person.has_pin && !saved.has_pin) {
        // The PIN went too, but the person left this list: say where the new one is set.
        say(T.savedMovedNoPin(saved.display_name, saved.location_ids.length));
        close();
        // The row left this list with its buttons: focus goes to the screen, as on the stale path.
        root.current?.focus();
      } else {
        say(T.saved(saved.display_name));
        close(`edit-${person.id}`);
      }
    });

  const edit = async (person: Staff, name: string, role: Role | null, places: string[] | null) => {
    const button = `edit-${person.id}`;
    const sameRole = role === null || role === person.role;
    const samePlaces =
      places === null ||
      (places.length === person.location_ids.length &&
        places.every((id) => person.location_ids.includes(id)));
    if (name === person.display_name && sameRole && samePlaces) {
      close(button);
      return null;
    }
    const sent = samePlaces ? null : places;
    if (sent !== null && clearsPin(person, sent)) {
      // Adding a place removes the PIN: say so and ask, before anything is sent.
      setPending({ id: person.id, name, role, places: sent });
      setOpen({ what: 'places', id: person.id });
      return null;
    }
    return save(person, name, role, sent);
  };

  const confirmPlaces = async (person: Staff, p: Pending) => {
    const problem = await save(person, p.name, p.role, p.places);
    if (problem !== null) setNote({ text: problem.text, tone: 'error' });
  };

  const reactivate = async (person: Staff) => {
    const problem = await attempt(async () => {
      const back = await api.call('updateStaffMember', {
        path: { id: person.id },
        body: { is_active: true, version: person.version },
      });
      change((rows) => replaceRow(rows, back));
      say(T.reactivated(back.display_name));
      // The old PIN is gone: the new one is asked for right away, among the active people.
      setView('active');
      setOpen({ what: 'pin', id: person.id });
    });
    if (problem !== null) setNote({ text: problem.text, tone: 'error' });
  };

  const setPin = (person: Staff, pin: string) =>
    fromRow(async () => {
      await api.call('setStaffPin', { path: { id: person.id }, body: { pin } });
      say(T.pinSaved(person.display_name));
      close(`pin-${person.id}`);
      // The PIN changed the row's version: read it again, so a later edit is not refused.
      try {
        const fresh = await api.call('getStaffMember', { path: { id: person.id } });
        change((rows) => replaceRow(rows, fresh));
      } catch (error) {
        if (isApiError(error) && error.status === 401) onExpired();
        else reload();
      }
    });

  const deactivate = async (person: Staff) => {
    const problem = await attempt(async () => {
      await api.call('archiveStaffMember', { path: { id: person.id } });
      change((rows) => dropRow(rows, person.id));
      say(T.deactivated(person.display_name));
      close(`deactivate-${person.id}`);
    });
    if (problem !== null) setNote({ text: problem.text, tone: 'error' });
  };

  const opener = (what: 'edit' | 'pin' | 'deactivate', id: string) => () => {
    setNote(null);
    setPending(null);
    setOpen({ what, id });
  };

  return (
    <div className="stack admin-screen" ref={root} tabIndex={-1}>
      <p className="hint">{T.intro}</p>
      <LocationPicker
        locations={locations}
        value={place}
        disabled={busy}
        onChange={(id) => {
          setPlace(id);
          setNote(null);
          setPending(null);
          setOpen(null);
        }}
      />
      <fieldset className="staff-view">
        <legend>{T.viewLabel}</legend>
        {(['active', 'inactive'] as const).map((v) => (
          <button
            key={v}
            type="button"
            className="btn btn-outline"
            aria-pressed={view === v}
            disabled={busy}
            onClick={() => {
              setView(v);
              setNote(null);
              close();
            }}
          >
            {v === 'active' ? T.viewActive : T.viewInactive}
          </button>
        ))}
      </fieldset>
      <Notes note={note} />
      {failed !== null && (
        <div className="stack">
          <p className="notice notice-error" role="alert">
            {failed}
          </p>
          <button type="button" className="btn btn-outline" disabled={busy} onClick={reload}>
            {S.admin.common.retry}
          </button>
        </div>
      )}
      {staff === null ? (
        failed === null && (
          <p className="progress">
            <Spinner />
            {T.loading}
          </p>
        )
      ) : (
        <>
          {shown.length === 0 ? (
            <p className="lead">{view === 'active' ? T.empty : T.emptyInactive}</p>
          ) : (
            <ul className="tablet-list" aria-label={T.list}>
              {shown.map((p) => {
                const self = p.id === staffId;
                const allowed = p.editable;
                const gone = !p.is_active;
                const isOpen = open !== null && open.id === p.id;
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
                        {gone ? (
                          <span className="chip chip-warn">{T.inactiveChip}</span>
                        ) : (
                          <span className={p.has_pin ? 'chip chip-ok' : 'chip chip-warn'}>
                            {p.has_pin ? T.withPin : T.noPin}
                          </span>
                        )}
                      </p>
                      {!gone && !p.has_pin && <p className="tablet-meta">{T.noPinNote}</p>}
                      {!allowed && !self && <p className="tablet-meta">{T.notYours}</p>}
                    </div>
                    {allowed && gone && (
                      <div className="admin-actions">
                        <button
                          type="button"
                          id={`reactivate-${p.id}`}
                          className="btn btn-outline"
                          aria-label={T.reactivate(p.display_name)}
                          disabled={busy}
                          onClick={() => void reactivate(p)}
                        >
                          {T.reactivateWord}
                        </button>
                      </div>
                    )}
                    {allowed && !gone && !isOpen && (
                      <div className="admin-actions">
                        <button
                          type="button"
                          id={`edit-${p.id}`}
                          className="btn btn-outline"
                          aria-label={T.edit(p.display_name)}
                          disabled={busy}
                          onClick={opener('edit', p.id)}
                        >
                          {S.admin.common.editWord}
                        </button>
                        <button
                          type="button"
                          id={`pin-${p.id}`}
                          className="btn btn-outline"
                          aria-label={
                            p.has_pin ? T.changePin(p.display_name) : T.setPin(p.display_name)
                          }
                          disabled={busy}
                          onClick={opener('pin', p.id)}
                        >
                          {p.has_pin ? T.changePinWord : T.setPinWord}
                        </button>
                        {!self && (
                          <button
                            type="button"
                            id={`deactivate-${p.id}`}
                            className="btn btn-outline"
                            aria-label={T.deactivate(p.display_name)}
                            disabled={busy}
                            onClick={opener('deactivate', p.id)}
                          >
                            {T.deactivateWord}
                          </button>
                        )}
                      </div>
                    )}
                    {isOpen && open.what === 'edit' && (
                      <PersonForm
                        formLabel={T.edit(p.display_name)}
                        initial={{
                          name: pending?.id === p.id ? pending.name : p.display_name,
                          role: self
                            ? null
                            : ((pending?.id === p.id ? pending.role : null) ?? p.role),
                        }}
                        roles={self ? [] : giveable}
                        {...(locations.length > 1
                          ? {
                              places: {
                                options: locations,
                                picked: pending?.id === p.id ? pending.places : p.location_ids,
                              },
                            }
                          : {})}
                        withPin={false}
                        button={S.admin.common.save}
                        focus
                        busy={busy}
                        onSubmit={(name, role, _pin, _key, places) => edit(p, name, role, places)}
                        onCancel={() => {
                          close(`edit-${p.id}`);
                        }}
                      />
                    )}
                    {isOpen && open.what === 'places' && pending !== null && (
                      <ConfirmArchive
                        title={T.addPlaceTitle(p.display_name)}
                        body={T.addPlaceBody}
                        yes={T.addPlaceYes}
                        busy={busy}
                        onYes={() => void confirmPlaces(p, pending)}
                        onCancel={() => {
                          setOpen({ what: 'edit', id: p.id });
                        }}
                      />
                    )}
                    {isOpen && open.what === 'pin' && (
                      <PinForm
                        person={p}
                        busy={busy}
                        onSubmit={(pin) => setPin(p, pin)}
                        onCancel={() => {
                          close(`pin-${p.id}`);
                        }}
                      />
                    )}
                    {isOpen && open.what === 'deactivate' && (
                      <ConfirmArchive
                        title={T.deactivateTitle(p.display_name)}
                        body={T.deactivateBody}
                        yes={T.deactivateYes}
                        busy={busy}
                        onYes={() => void deactivate(p)}
                        onCancel={() => {
                          close(`deactivate-${p.id}`);
                        }}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {giveable.length > 0 && (
            <div className="admin-area">
              <PersonForm
                key={place}
                formLabel={T.add}
                initial={{ name: '', role: null }}
                roles={giveable}
                withPin
                button={T.add}
                busy={busy}
                onSubmit={add}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
