import { useId, useRef } from 'react';
import { EXPENSES_ES as T } from './expensesStrings';
import type { PhotoState } from './useReceiptPhoto';

/**
 * "Foto del ticket" in Más detalles: the camera, or the gallery, then the thumbnail with what
 * the upload is doing. The two inputs are the browser's own (`capture` opens the rear camera on
 * a phone).
 */
export function ReceiptPicker({
  state,
  onPick,
  onRetry,
  onRemove,
}: {
  state: PhotoState;
  onPick: (file: File) => void;
  onRetry: () => void;
  onRemove: () => void;
}) {
  const ids = useId();
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const choose = (input: HTMLInputElement | null) => {
    const file = input?.files?.[0];
    if (file !== undefined) onPick(file);
    if (input) input.value = ''; // the same photo can be picked again
  };
  return (
    <div className="field expense-photo" role="group" aria-labelledby={`${ids}-label`}>
      <span id={`${ids}-label`} className="pos-label">
        {T.photo.label}
      </span>
      <input
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        data-testid="receipt-camera"
        onChange={() => {
          choose(camera.current);
        }}
      />
      <input
        ref={gallery}
        type="file"
        accept="image/*"
        hidden
        data-testid="receipt-gallery"
        onChange={() => {
          choose(gallery.current);
        }}
      />
      {state.status === 'none' ? (
        <div className="pos-quick">
          <button
            type="button"
            className="pos-chip"
            onClick={() => {
              camera.current?.click();
            }}
          >
            {T.photo.take}
          </button>
          <button
            type="button"
            className="pos-chip"
            onClick={() => {
              gallery.current?.click();
            }}
          >
            {T.photo.gallery}
          </button>
        </div>
      ) : (
        <div className="expense-photo-row">
          <img className="expense-thumb" src={state.preview} alt={T.photo.alt} />
          <div className="expense-photo-state">
            {state.status === 'uploading' && (
              <>
                <progress aria-label={T.photo.uploading} />
                <span role="status">{T.photo.uploading}</span>
              </>
            )}
            {state.status === 'ready' && <span role="status">{T.photo.ready}</span>}
            {state.status === 'failed' && (
              <>
                <span role="alert">{T.photo.failed}</span>
                <button type="button" className="btn btn-outline" onClick={onRetry}>
                  {T.photo.retry}
                </button>
              </>
            )}
            <button type="button" className="btn btn-outline" onClick={onRemove}>
              {T.photo.remove}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
