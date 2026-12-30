import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { isApiError } from '@tamal/api-client';
import { HoldPage } from '../../shell/HoldPage';
import { noAnswer } from '../../noAnswer';
import { S } from '../../strings';
import { Spinner } from '../../ui/Shell';
import { SlidePanel } from '../../ui/SlidePanel';
import { ConfirmArchive, useRunner } from './kit';

/** Why a write did not go through. `lost`: no answer came, so it may be stored. */
export interface Problem {
  text: string;
  lost: boolean;
  error: unknown;
}

/** `useRunner` for a panel or a question: it also says when nobody knows what became of the write. */
export function useWrite(onExpired: () => void, reload: () => void, gone?: string) {
  const { busy, run } = useRunner(onExpired, reload, gone);
  const write = async (
    call: () => Promise<void>,
    options?: { reload?: boolean },
  ): Promise<Problem | null> => {
    const seen: { error: unknown } = { error: null };
    const text = await run(async () => {
      try {
        await call();
      } catch (error) {
        seen.error = error;
        throw error;
      }
    }, options);
    if (text === null) return null;
    const lost = noAnswer(seen.error);
    return { text: lost ? S.admin.common.saveUnknown : text, lost, error: seen.error };
  };
  return { busy, write };
}

/** The row is not there any more: said on the page, since there is nothing left to change. */
export const isGone = (problem: Problem): boolean =>
  isApiError(problem.error) && problem.error.status === 404;

/**
 * An edit. When the one before had no answer (`again`) and this one is refused for its version,
 * that one may be what the server has: `read` tells, and then it is saved.
 */
export async function sendEdit<T>(
  again: boolean,
  send: () => Promise<T>,
  read: () => Promise<T>,
  same: (now: T) => boolean,
): Promise<T> {
  try {
    return await send();
  } catch (error) {
    if (!again || !isApiError(error) || error.code !== 'version_conflict') throw error;
    const now = await read();
    if (!same(now)) throw error;
    return now;
  }
}

/**
 * A short form in a panel. `problem` is what the last save came to: while nobody knows if it was
 * stored the fields are locked, so the same save goes again and never another one over it.
 */
export function FormPanel({
  title,
  button,
  dirty,
  busy,
  problem,
  inField = false,
  locked = false,
  canSave = true,
  question,
  ask,
  startTyping = true,
  onSubmit,
  onClose,
  extra,
  children,
}: {
  title: string;
  button: string;
  dirty: boolean;
  busy: boolean;
  problem: Problem | null;
  /** The problem is said beside its field, not over the button. */
  inField?: boolean;
  /** Something else of the panel is being written: nothing here is sent, typed or closed. */
  locked?: boolean;
  canSave?: boolean;
  /** Asked before it is sent: it takes the button's place. */
  question?: ReactNode;
  /** Why closing asks, when it is not what was typed. */
  ask?: { title: string; text: string; leave: string } | undefined;
  /** It opens on its first field. Not where the panel is also read: a phone's keyboard covers it. */
  startTyping?: boolean;
  onSubmit: () => void;
  onClose: () => void;
  /** Under the form: what is not saved with its button. */
  extra?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const save = useRef<HTMLButtonElement>(null);
  const doubt = problem?.lost === true;
  const asking = question !== undefined;
  const opening = useRef(startTyping);
  useEffect(() => {
    if (opening.current) form.current?.querySelector<HTMLElement>('input')?.focus();
  }, []);
  // A save that did not go through, or a question answered no: back to the field to correct, else
  // to the button. The browser dropped the focus when it was disabled or taken away.
  const waited = useRef(false);
  useEffect(() => {
    if (busy || asking) {
      waited.current = true;
      return;
    }
    if (!waited.current) return;
    waited.current = false;
    if (document.activeElement?.matches('input, select, button') === true) return;
    const wrong = form.current?.querySelector<HTMLElement>('[aria-invalid="true"]:enabled');
    (wrong ?? save.current)?.focus();
  }, [busy, asking, problem]);
  return (
    <SlidePanel
      title={title}
      dirty={dirty || doubt}
      busy={busy || locked}
      onClose={onClose}
      {...(ask === undefined ? {} : { ask })}
      footer={
        question ?? (
          <>
            {problem !== null && !inField && (
              <p className="field-error" role="alert">
                {problem.text}
              </p>
            )}
            <button
              ref={save}
              type="submit"
              form={id}
              className="btn btn-primary"
              disabled={busy || locked || !(canSave || doubt)}
            >
              {busy && <Spinner />}
              {button}
            </button>
          </>
        )
      }
    >
      {(dirty || doubt) && <HoldPage />}
      <form
        id={id}
        ref={form}
        aria-label={title}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && !locked && !asking) onSubmit();
        }}
      >
        <fieldset className="admin-fields" disabled={busy || locked || doubt || asking}>
          {children}
        </fieldset>
      </form>
      {extra}
    </SlidePanel>
  );
}

/**
 * "¿Archivar …?" with its own write: what the server refuses is said beside the question, which
 * stays for another try. It locks what is around it while it is sent (`onBusy`), so its answer is
 * always seen; taken away without knowing if it was done, `onUnknown` says so.
 */
export function AskWrite({
  title,
  body,
  yes,
  gone,
  call,
  onExpired,
  reload,
  onBusy,
  onUnknown,
  onGone,
  onCancel,
}: {
  title: string;
  body: string;
  yes?: string;
  gone?: string;
  /** Does it and closes the question. */
  call: () => Promise<void>;
  onExpired: () => void;
  reload: () => void;
  onBusy: (busy: boolean) => void;
  onUnknown: () => void;
  onGone: (text: string) => void;
  onCancel: () => void;
}) {
  const { busy, write } = useWrite(onExpired, reload, gone);
  const [problem, setProblem] = useState<Problem | null>(null);
  useEffect(() => {
    onBusy(busy);
    return () => {
      onBusy(false);
    };
  }, [busy, onBusy]);
  const left = useRef({ lost: false, onUnknown });
  left.current = { lost: problem?.lost === true, onUnknown };
  useEffect(
    () => () => {
      if (left.current.lost) left.current.onUnknown();
    },
    [],
  );
  return (
    <div className="stack admin-ask">
      {problem !== null && (
        <p className="notice notice-error" role="alert">
          {problem.text}
        </p>
      )}
      <ConfirmArchive
        title={title}
        body={body}
        busy={busy}
        {...(yes === undefined ? {} : { yes })}
        onYes={() => {
          setProblem(null);
          void write(call).then((failed) => {
            if (failed !== null && isGone(failed)) onGone(failed.text);
            else setProblem(failed);
          });
        }}
        onCancel={onCancel}
      />
    </div>
  );
}
