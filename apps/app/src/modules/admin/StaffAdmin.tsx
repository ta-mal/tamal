import { useEffect, useId, useRef, useState } from 'react';
import { isApiError, newIdempotencyKey, type Role, type Staff } from '@tamal/api-client';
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
import { checkPin, isPinTaken, mayManage, peopleAt, rolesYouMayGive } from './staff';

const T = S.admin.staff;

/** Why a write failed: its words, whether they are about the PIN, and whether to keep the PIN typed. */
interface Problem {
  text: string;
  pin: boolean;
  /** No answer came (offline): the PIN stays typed, so a retry is the same request. */
  keepPin: boolean;
}

/**
 * A PIN typed twice, never shown: `type="password"`, no autocomplete, kept only in the form's
 * memory while it is open and cleared after every answer of the server. Never logged.
 */
function PinFields({
  id,
  label,
  pin,
  again,
  error,
  focus,
  onPin,
  onAgain,
}: {
  id: string;
  label: string;
  pin: string;
  again: string;
  error: string | null;
  focus?: boolean;
  onPin: (value: string) => void;
  onAgain: (value: string) => void;
}) {
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus === true) first.current?.focus();
  }, [focus]);
  const described = [`${id}-ph`, ...(error === null ? [] : [`${id}-pe`])].join(' ');
  const common = {
    type: 'password',
    inputMode: 'numeric',
    autoComplete: 'off',
    maxLength: 6,
    spellCheck: false,
    'data-1p-ignore': true,
    'data-lpignore': 'true',
    'aria-invalid': error !== null,
    'aria-describedby': described,
  } as const;
  return (
    <>
      <div className="field admin-pin">
        <label htmlFor={`${id}-p`}>{label}</label>
        <input
          id={`${id}-p`}
          ref={first}
          {...common}
          value={pin}
          onChange={(e) => {
            onPin(e.target.value);
          }}
        />
      </div>
      <div className="field admin-pin">
        <label htmlFor={`${id}-p2`}>{T.pinAgain}</label>
        <input
          id={`${id}-p2`}
          {...common}
          value={again}
          onChange={(e) => {
            onAgain(e.target.value);
          }}
        />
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
  withPin,
  button,
  focus,
  busy,
  onSubmit,
  onCancel,
}: {
  formLabel: string;
  initial: { name: string; role: Role | null };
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
  ) => Promise<Problem | null>;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(initial.name);
  const [role, setRole] = useState<Role | null>(initial.role ?? roles[0] ?? null);
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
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
    const pinWrong = withPin && (pin !== '' || again !== '') ? pinProblem(pin, again) : null;
    setNameError(checked.ok ? null : T.nameError);
    setPinError(pinWrong);
    setFormError(null);
    if (!checked.ok || pinWrong !== null) return;
    const sent = withPin && pin !== '' ? pin : null;
    const problem = await onSubmit(checked.value, role, sent, key.current);
    if (problem === null) {
      setPin('');
      setAgain('');
      if (initial.name === '') {
        setName('');
        key.current = newIdempotencyKey();
      }
      return;
    }
    if (!problem.keepPin) {
      setPin('');
      setAgain('');
      // The PIN is gone from the form: the next try is a new request.
      key.current = newIdempotencyKey();
    }
    if (problem.pin) setPinError(problem.text);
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
      {withPin && (
        <PinFields
          id={id}
          label={T.pinOptional}
          pin={pin}
          again={again}
          error={pinError}
          onPin={(v) => {
            setPin(v);
            setPinError(null);
            fresh();
          }}
          onAgain={(v) => {
            setAgain(v);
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
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  async function submit() {
    const wrong = pinProblem(pin, again);
    setError(wrong);
    if (wrong !== null) return;
    const problem = await onSubmit(pin);
    if (problem === null) return; // the form closes, and its memory with it
    if (!problem.keepPin) {
      setPin('');
      setAgain('');
    }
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
        pin={pin}
        again={again}
        error={error}
        focus
        onPin={(v) => {
          setPin(v);
          setError(null);
        }}
        onAgain={(v) => {
          setAgain(v);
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

type Open = { what: 'edit' | 'pin' | 'deactivate'; id: string } | null;

/**
 * The team of one location (contract 3, "Staff and devices"): add a person with a role and a
 * PIN, change the name or the role, set or replace the PIN, and deactivate. What an account may
 * do follows its role (`staff.ts`); the API checks it again. The PIN goes only to the API.
 */
export function StaffAdmin({ admin }: { admin: AdminContextValue }) {
  const { api, locations, onExpired, role: mine, staffId } = admin;
  const [place, setPlace] = useState(locations[0]?.id ?? '');
  const [note, setNote] = useState<Note | null>(null);
  const [open, setOpen] = useState<Open>(null);
  const root = useRef<HTMLDivElement>(null);
  const {
    data: staff,
    failed,
    reload,
    change,
  } = useServerData<Staff[]>(() => api.listAll('listStaff'), api, onExpired, T.loadError);
  const { busy, run } = useRunner(onExpired, reload, T.gone);
  const focusBack = useFocusReturn(open === null ? null : `${open.what}-${open.id}`, root);

  if (place === '') return <p className="notice">{S.admin.common.noPlace}</p>;

  const shown = peopleAt(staff ?? [], place);
  const giveable = rolesYouMayGive(mine);
  const say = (text: string) => {
    setNote({ text, tone: 'ok' });
  };
  const close = (button?: string) => {
    if (button !== undefined) focusBack(button);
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
    return { text, pin: isPinTaken(seen.error), keepPin: offline };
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

  const edit = async (person: Staff, name: string, role: Role | null) => {
    const button = `edit-${person.id}`;
    const sameRole = role === null || role === person.role;
    if (name === person.display_name && sameRole) {
      close(button);
      return null;
    }
    return attempt(async () => {
      const saved = await api.call('updateStaffMember', {
        path: { id: person.id },
        body: {
          display_name: name,
          ...(role === null ? {} : { role }),
          version: person.version,
        },
      });
      change((rows) => replaceRow(rows, saved));
      say(T.saved(saved.display_name));
      close(button);
    });
  };

  const setPin = (person: Staff, pin: string) =>
    attempt(async () => {
      await api.call('setStaffPin', { path: { id: person.id }, body: { pin } });
      say(T.pinSaved(person.display_name));
      close(`pin-${person.id}`);
      // The PIN changed the row's version: read it again, so a later edit is not refused.
      try {
        const fresh = await api.call('getStaffMember', { path: { id: person.id } });
        change((rows) => replaceRow(rows, fresh));
      } catch {
        reload();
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
          setOpen(null);
        }}
      />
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
            <p className="lead">{T.empty}</p>
          ) : (
            <ul className="tablet-list" aria-label={T.list}>
              {shown.map((p) => {
                const self = p.id === staffId;
                const allowed = mayManage(mine, p.role);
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
                        <span className={p.has_pin ? 'chip chip-ok' : 'chip chip-warn'}>
                          {p.has_pin ? T.withPin : T.noPin}
                        </span>
                      </p>
                      {!allowed && !self && <p className="tablet-meta">{T.notYours}</p>}
                    </div>
                    {allowed && !isOpen && (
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
                        initial={{ name: p.display_name, role: self ? null : p.role }}
                        roles={self ? [] : giveable}
                        withPin={false}
                        button={S.admin.common.save}
                        focus
                        busy={busy}
                        onSubmit={(name, role) => edit(p, name, role)}
                        onCancel={() => {
                          close(`edit-${p.id}`);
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
