import { useCallback, useEffect, useState } from 'react';
import { type StoredFile, isApiError } from '@tamal/api-client';
import type { AdminContextValue } from '../../../admin/AdminContext';
import { Sheet } from '../../../pos/floor/FloorSheet';
import '../../../pos/floor.css';
import '../../../pos/orderSheet.css';
import './expenses.css';
import { EXPENSES_ES as T } from './expensesStrings';

/**
 * Opens the photo of an expense. The link `GET /v1/files/{id}` gives lasts 10 minutes, so it is
 * asked for every time the photo is opened, never kept; if the picture does not load (the link
 * ran out while the sheet stayed open), "Abrir de nuevo" asks for a new one.
 */
export function ReceiptViewer({
  admin,
  fileId,
  onClose,
}: {
  admin: AdminContextValue;
  fileId: string;
  onClose: () => void;
}) {
  const { api, onExpired } = admin;
  const [file, setFile] = useState<StoredFile | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const load = useCallback(() => {
    setFile(null);
    setProblem(null);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    const live = { on: true };
    void (async () => {
      try {
        const got = await api.call('getFile', { path: { id: fileId } });
        if (live.on) setFile(got);
      } catch (error) {
        if (isApiError(error) && error.status === 401) onExpired();
        else if (live.on) setProblem(T.photo.openFailed);
      }
    })();
    return () => {
      live.on = false;
    };
  }, [api, fileId, onExpired, attempt]);

  return (
    <Sheet title={T.photo.viewerTitle} onClose={onClose}>
      <div className="expense-viewer">
        {problem !== null ? (
          <>
            <p className="notice notice-error" role="alert">
              {problem}
            </p>
            <button type="button" className="btn btn-outline" onClick={load}>
              {T.photo.openAgain}
            </button>
          </>
        ) : file === null ? (
          <p className="hint" role="status">
            {T.photo.opening}
          </p>
        ) : file.url == null ? (
          <p className="notice notice-error" role="alert">
            {T.photo.openFailed}
          </p>
        ) : file.mime.startsWith('image/') ? (
          <img
            className="expense-photo-full"
            src={file.url}
            alt={T.photo.alt}
            onError={() => {
              setProblem(T.photo.expired);
            }}
          />
        ) : (
          <a className="btn btn-outline" href={file.url} target="_blank" rel="noreferrer">
            {T.photo.file}
          </a>
        )}
      </div>
    </Sheet>
  );
}
