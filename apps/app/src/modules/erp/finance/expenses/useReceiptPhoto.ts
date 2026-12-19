import { useEffect, useState } from 'react';
import type { ApiClient } from '@tamal/api-client';
import { type PhotoState, ReceiptUpload } from './receiptUpload';

export type { PhotoState };

/** The receipt photo of a "Nuevo gasto" (#1116): `ReceiptUpload` with its state in React. */
export function useReceiptPhoto(api: Pick<ApiClient, 'call'>) {
  const [state, setState] = useState<PhotoState>({ status: 'none' });
  const [upload] = useState(() => new ReceiptUpload(api, setState));
  useEffect(
    () => () => {
      upload.dispose();
    },
    [upload],
  );
  return {
    state,
    pick: (file: Blob) => {
      upload.pick(file);
    },
    retry: () => upload.retry(),
    remove: () => {
      upload.remove();
    },
    settled: () => upload.settled(),
  };
}
