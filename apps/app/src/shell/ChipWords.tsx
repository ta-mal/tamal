/**
 * TM-1590: a chip's words, split at the first " · " into what it says and what to do about it
 * ("Sin internet" · "se guarda aquí"). The text is the same string, so a screen reader and a
 * test read it whole; on a phone, when two chips must share one line, CSS puts the tail away.
 */
export function ChipWords({ text }: { text: string }) {
  const at = text.indexOf(' · ');
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <span className="chip-tail">{text.slice(at)}</span>
    </>
  );
}
