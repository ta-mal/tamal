/**
 * Short messages that confirm something happened ("Turno cerrado") or say that it did not.
 *
 * A store outside React, so anything can speak: `toasts.show({ text })`. One message at a
 * time: a new one replaces the one on screen. A message that needs an answer is not a toast.
 */

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  text: string;
  /** error is read out at once by a screen reader; the others wait for a pause. */
  tone: 'neutral' | 'ok' | 'error';
  action?: ToastAction;
}

export interface Toasts {
  getState: () => Toast | null;
  subscribe: (listener: () => void) => () => void;
  show: (toast: { text: string; tone?: Toast['tone']; action?: ToastAction }) => number;
  /** Removes the message if it is still the one on screen. */
  dismiss: (id: number) => void;
}

export function createToasts(): Toasts {
  let current: Toast | null = null;
  let nextId = 1;
  const listeners = new Set<() => void>();

  function set(next: Toast | null): void {
    current = next;
    for (const listener of listeners) listener();
  }

  return {
    getState: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    show({ text, tone = 'neutral', action }) {
      const id = nextId++;
      set({ id, text, tone, ...(action === undefined ? {} : { action }) });
      return id;
    },
    dismiss(id) {
      if (current?.id === id) set(null);
    },
  };
}
