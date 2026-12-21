import { useCallback, useEffect, useRef, useState } from 'react';
import type { Floor } from '../../../local/queries';
import { S } from '../../../strings';

/**
 * #1283 (proposed, recommended default): two tablets that opened one table made two bills and one
 * of them was folded into the other, and the waiter was told nothing. Both tablets say it, once,
 * for a few seconds: "Mesa 5 tenía 2 cuentas: se unieron en una."
 */
export function useJoinNotice(floor: Floor | null) {
  const [text, setText] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
    },
    [],
  );
  const labelOf = useCallback(
    (tableId: string): string | null => {
      for (const area of floor?.areas ?? []) {
        const found = area.tables.find((each) => each.table.id === tableId);
        if (found !== undefined) return found.table.label;
      }
      return null;
    },
    [floor],
  );
  const say = useCallback((message: string) => {
    setText(message);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setText(null);
    }, 9000);
  }, []);
  /** This tablet joined `count` bills of a table. */
  const joined = useCallback(
    (tableId: string, count: number) => {
      const label = labelOf(tableId);
      if (label !== null) say(S.pos.floor.joinedNote(label, count));
    },
    [labelOf, say],
  );
  /** The other tablet joined them: this screen followed the bill that stayed. */
  const joinedAway = useCallback(
    (tableId: string | null) => {
      const label = tableId === null ? null : labelOf(tableId);
      say(label === null ? S.pos.floor.joinedAwayNoTable : S.pos.floor.joinedAway(label));
    },
    [labelOf, say],
  );
  /** Another tablet folded a bill into the one on this screen (the bill may be of any table). */
  const joinedInto = useCallback(() => {
    say(S.pos.floor.joinedInto);
  }, [say]);
  return { text, joined, joinedAway, joinedInto };
}

export function JoinNotice({ text }: { text: string | null }) {
  if (text === null) return null;
  return (
    <p className="pos-join-note" role="status" data-testid="join-notice">
      {text}
    </p>
  );
}
