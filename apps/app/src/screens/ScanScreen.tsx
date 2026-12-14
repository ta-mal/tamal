import { useEffect, useRef, useState } from 'react';
import { codeFromQrText } from '../device/pairingLink';
import { S } from '../strings';
import { Shell } from '../ui/Shell';

interface Props {
  onCode: (code: string) => void;
  /** No camera (or none wanted): type the manager's code instead (#319). */
  onType: () => void;
  onCancel: () => void;
}

type Problem = 'denied' | 'noCamera' | 'notTamal' | null;

interface Detector {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}

/** The browser's own QR reader where it has one, else jsQR (loaded only when needed). */
async function makeReader(): Promise<(canvas: HTMLCanvasElement) => Promise<string | null>> {
  const Native = (globalThis as { BarcodeDetector?: new (o: object) => Detector }).BarcodeDetector;
  if (Native !== undefined) {
    const detector = new Native({ formats: ['qr_code'] });
    return async (canvas) => (await detector.detect(canvas))[0]?.rawValue ?? null;
  }
  const { default: jsQR } = await import('jsqr');
  return (canvas) => {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx === null) return Promise.resolve(null);
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return Promise.resolve(
      jsQR(data, width, height, { inversionAttempts: 'dontInvert' })?.data ?? null,
    );
  };
}

/** Scans the pairing QR with the tablet's camera. Nothing is sent until the code is a Tamal one. */
export function ScanScreen({ onCode, onType, onCancel }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<Problem>(null);
  const [live, setLive] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // The camera keeps running when the parent re-renders with a new `onCode`.
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    const canvas = document.createElement('canvas');

    async function start() {
      // Absent on a page served over plain http, and on some kiosks.
      if (!('mediaDevices' in navigator)) {
        setProblem('noCamera');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false,
        });
      } catch (error) {
        setProblem(
          error instanceof DOMException && error.name === 'NotAllowedError' ? 'denied' : 'noCamera',
        );
        return;
      }
      if (stopped || video.current === null) {
        // The screen closed while the camera was being opened: turn it off again.
        stream.getTracks().forEach((t) => {
          t.stop();
        });
        return;
      }
      video.current.srcObject = stream;
      await video.current.play().catch(() => undefined);
      setLive(true);
      const read = await makeReader();
      const tick = async () => {
        const v = video.current;
        if (stopped || v === null) return;
        if (v.videoWidth > 0) {
          canvas.width = v.videoWidth;
          canvas.height = v.videoHeight;
          canvas.getContext('2d', { willReadFrequently: true })?.drawImage(v, 0, 0);
          const text = await read(canvas).catch(() => null);
          if (text !== null) {
            const code = codeFromQrText(text);
            if (code !== null) {
              onCodeRef.current(code);
              return;
            }
            setProblem('notTamal');
          }
        }
        timer = window.setTimeout(() => void tick(), 200);
      };
      void tick();
    }

    void start();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => {
        t.stop();
      });
    };
  }, [attempt]);

  const blocked = problem === 'denied' || problem === 'noCamera';
  return (
    <Shell center>
      <section className="scan stack narrow" aria-labelledby="scan-title">
        <h1 id="scan-title" className="title">
          {S.scan.title}
        </h1>
        <div className="viewfinder" data-live={live && !blocked} hidden={blocked}>
          <video ref={video} muted playsInline aria-hidden="true" />
          <span className="viewfinder-frame" aria-hidden="true" />
          {!live && !blocked && <p className="viewfinder-note">{S.scan.starting}</p>}
        </div>
        <p className="lead" aria-live="polite">
          {problem === null ? S.scan.hint : S.scan[problem]}
        </p>
        <div className="row">
          {blocked && (
            <button
              type="button"
              className="btn btn-primary btn-pos"
              onClick={() => {
                setProblem(null);
                setLive(false);
                setAttempt((n) => n + 1);
              }}
            >
              {S.scan.retry}
            </button>
          )}
          <button type="button" className="btn btn-outline btn-pos" onClick={onType}>
            {S.welcome.noCamera}
          </button>
          <button type="button" className="btn btn-outline btn-pos" onClick={onCancel}>
            {S.scan.cancel}
          </button>
        </div>
      </section>
    </Shell>
  );
}
