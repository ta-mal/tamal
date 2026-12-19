import type { ApiClient } from '@tamal/api-client';
import { shrinkPhoto } from './receiptPhoto';

export type PhotoState =
  | { status: 'none' }
  | { status: 'uploading'; preview: string }
  | { status: 'ready'; preview: string; fileId: string }
  | { status: 'failed'; preview: string };

interface Previews {
  make: (blob: Blob) => string;
  revoke: (url: string) => void;
}

/**
 * The receipt photo's upload, without React (so its races can be tested): the photo is shrunk and
 * uploaded the moment it is picked, and `settled` is what Guardar waits for: the file's id, or null
 * when there is no photo or it did not go up.
 *
 * Picking another photo (or removing it) while one is still in flight makes the first one stale:
 * its answer changes nothing, neither the state nor what a retry would send.
 */
export class ReceiptUpload {
  private current = 0;
  private done: Promise<string | null> = Promise.resolve(null);
  private source: Blob | null = null;
  private small: Blob | null = null;
  private preview: string | null = null;

  constructor(
    private readonly api: Pick<ApiClient, 'call'>,
    private readonly onState: (state: PhotoState) => void,
    private readonly shrink: (file: Blob) => Promise<Blob> = shrinkPhoto,
    private readonly previews: Previews = {
      make: (blob) => URL.createObjectURL(blob),
      revoke: (url) => {
        URL.revokeObjectURL(url);
      },
    },
  ) {}

  /** A photo was taken or chosen: show it and start the upload. */
  pick(file: Blob): void {
    this.forget();
    this.source = file;
    this.small = null;
    this.preview = this.previews.make(file);
    void this.upload();
  }

  /** Send the same photo again. Answers the file's id, or null if it failed again. */
  retry(): Promise<string | null> {
    return this.preview === null ? Promise.resolve(null) : this.upload();
  }

  remove(): void {
    this.forget();
    this.source = null;
    this.small = null;
    this.current += 1;
    this.done = Promise.resolve(null);
    this.onState({ status: 'none' });
  }

  settled(): Promise<string | null> {
    return this.done;
  }

  dispose(): void {
    this.current += 1;
    this.forget();
  }

  private forget(): void {
    if (this.preview !== null) this.previews.revoke(this.preview);
    this.preview = null;
  }

  private upload(): Promise<string | null> {
    const n = ++this.current;
    const shown = this.preview;
    const file = this.source;
    if (shown === null || file === null) return Promise.resolve(null);
    this.onState({ status: 'uploading', preview: shown });
    const stale = () => this.current !== n;
    this.done = (async (): Promise<string | null> => {
      try {
        const shrunk = this.small ?? (await this.shrink(file));
        if (!stale()) this.small = shrunk; // only the photo still wanted keeps its shrunk copy
        const stored = await this.api.call('uploadFile', {
          body: { file: shrunk, purpose: 'expense_receipt' },
        });
        if (!stale()) this.onState({ status: 'ready', preview: shown, fileId: stored.id });
        return stale() ? null : stored.id;
      } catch {
        if (!stale()) this.onState({ status: 'failed', preview: shown });
        return null;
      }
    })();
    return this.done;
  }
}
