import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiClient } from '@tamal/api-client';
import { shrinkPhoto } from './receiptPhoto';

export type PhotoState =
  | { status: 'none' }
  | { status: 'uploading'; preview: string }
  | { status: 'ready'; preview: string; fileId: string }
  | { status: 'failed'; preview: string };

/**
 * The receipt photo of a "Nuevo gasto" (#1116). The upload starts the moment a photo is picked
 * (shrunk first), so by the time the amount and category are typed it is usually done. `settled`
 * is what Guardar waits for: the file's id, or null when the upload failed (the expense is then
 * saved without it and the photo can be retried).
 */
export function useReceiptPhoto(api: Pick<ApiClient, 'call'>) {
  const [state, setState] = useState<PhotoState>({ status: 'none' });
  const preview = useRef<string | null>(null);
  const source = useRef<Blob | null>(null);
  const small = useRef<Blob | null>(null);
  const run = useRef<{ n: number; done: Promise<string | null> } | null>(null);

  const forget = useCallback(() => {
    if (preview.current !== null) URL.revokeObjectURL(preview.current);
    preview.current = null;
  }, []);
  useEffect(() => forget, [forget]);

  const upload = useCallback(
    (shown: string): Promise<string | null> => {
      const n = (run.current?.n ?? 0) + 1;
      setState({ status: 'uploading', preview: shown });
      const done = (async (): Promise<string | null> => {
        try {
          const file = source.current;
          if (file === null) return null;
          small.current ??= await shrinkPhoto(file);
          const stored = await api.call('uploadFile', {
            body: { file: small.current, purpose: 'expense_receipt' },
          });
          if (run.current?.n === n)
            setState({ status: 'ready', preview: shown, fileId: stored.id });
          return stored.id;
        } catch {
          if (run.current?.n === n) setState({ status: 'failed', preview: shown });
          return null;
        }
      })();
      run.current = { n, done };
      return done;
    },
    [api],
  );

  /** A photo was taken or chosen: show it and start the upload. */
  const pick = useCallback(
    (file: Blob) => {
      forget();
      source.current = file;
      small.current = null;
      preview.current = URL.createObjectURL(file);
      void upload(preview.current);
    },
    [forget, upload],
  );

  /** Send the same photo again. Answers the file's id, or null if it failed again. */
  const retry = useCallback((): Promise<string | null> => {
    if (preview.current === null) return Promise.resolve(null);
    return upload(preview.current);
  }, [upload]);

  const remove = useCallback(() => {
    forget();
    source.current = null;
    small.current = null;
    run.current = { n: (run.current?.n ?? 0) + 1, done: Promise.resolve(null) };
    setState({ status: 'none' });
  }, [forget]);

  const settled = useCallback(
    (): Promise<string | null> => run.current?.done ?? Promise.resolve(null),
    [],
  );

  return { state, pick, retry, remove, settled };
}
