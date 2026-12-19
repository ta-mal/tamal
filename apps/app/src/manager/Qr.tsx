import { useMemo } from 'react';
import { qrPath } from './qrPath';

/** A QR code as SVG squares, with the four-module quiet zone scanners need. */
export function Qr({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => qrPath(text), [text]);
  return (
    <svg
      className="qr"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#0B1F17" />
    </svg>
  );
}
