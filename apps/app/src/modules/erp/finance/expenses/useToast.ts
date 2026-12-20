import { useEffect, useState } from 'react';

const TOAST_MS = 4_000;

/** A short notice ("Gasto guardado") that clears itself, so it never stays over the rows below. */
export function useToast(): [string, (text: string) => void] {
  const [toast, setToast] = useState('');
  useEffect(() => {
    if (toast === '') return;
    const id = setTimeout(() => {
      setToast('');
    }, TOAST_MS);
    return () => {
      clearTimeout(id);
    };
  }, [toast]);
  return [toast, setToast];
}
