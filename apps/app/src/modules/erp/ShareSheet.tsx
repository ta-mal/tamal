import { useState } from 'react';
import { toast } from 'sonner';
import { Sheet } from '../pos/floor/FloorSheet';
import '../pos/floor.css';
import './share.css';

const T = {
  title: 'Compartir',
  message: 'Mensaje',
  whatsapp: 'WhatsApp',
  copy: 'Copiar texto',
  copied: 'Texto copiado',
  notCopied: 'No se pudo copiar. Selecciona el texto y cópialo.',
} as const;

/** A text ready to send: it is seen first, then goes to WhatsApp or is copied. */
export function ShareSheet({
  text,
  onClose,
  onShared,
}: {
  text: string;
  onClose: () => void;
  /** WhatsApp was opened or the text was copied: whether it was sent cannot be known. */
  onShared?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const done = () => {
    onShared?.();
    onClose();
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      setFailed(true);
      return;
    }
    toast.success(T.copied);
    done();
  };
  return (
    <Sheet
      title={T.title}
      onClose={onClose}
      footer={
        <div className="share-ways">
          <button type="button" className="btn btn-outline" onClick={() => void copy()}>
            {T.copy}
          </button>
          <a
            className="btn btn-primary"
            href={`https://wa.me/?text=${encodeURIComponent(text)}`}
            target="_blank"
            rel="noreferrer"
            onClick={done}
          >
            {T.whatsapp}
          </a>
        </div>
      }
    >
      {/* focusable: a long text scrolls with the keyboard too */}
      <pre className="share-text" role="region" aria-label={T.message} tabIndex={0}>
        {text}
      </pre>
      {failed && (
        <p className="notice notice-error" role="alert">
          {T.notCopied}
        </p>
      )}
    </Sheet>
  );
}
