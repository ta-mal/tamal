/** Text for the eye and, where it is an abbreviation, the whole words for a screen reader. */
export function Said({ seen, spoken }: { seen: string; spoken: string }) {
  return (
    <>
      <span aria-hidden="true">{seen}</span>
      <span className="pos-sr">{spoken}</span>
    </>
  );
}
