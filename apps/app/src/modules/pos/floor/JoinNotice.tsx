import { useCallback, useEffect, useRef, useState } from 'react';
import type { Floor } from '../../../local/queries';
import { stampNow } from '../../../local/serverClock';
import { S } from '../../../strings';
import { joinsByOthers, type KnownMarks } from './otherJoins';
import { firstName, floorOrders, sentTwiceByOthers } from './sentTwice';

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
  /** #1294: the floor read a join another tablet made (`joinsByOthers`). */
  const joinedOnFloor = useCallback(
    (tableIds: readonly string[]) => {
      const [only, ...rest] = tableIds;
      if (only === undefined) return;
      const label = rest.length === 0 ? labelOf(only) : null;
      say(label === null ? S.pos.floor.joinedOnFloorMany : S.pos.floor.joinedOnFloor(label));
    },
    [labelOf, say],
  );
  /** TM-2126: another tablet had sent what this tablet's Enviar named ("Mesa 6: Ana ya envió esto."). */
  const sentTwice = useCallback(
    (tableId: string | null, name: string | null) => {
      say(S.pos.floor.sentTwice(tableId === null ? null : labelOf(tableId), name));
    },
    [labelOf, say],
  );
  return { text, say, joined, joinedAway, joinedInto, joinedOnFloor, sentTwice };
}

/** TM-2126: the sends already judged, for the whole session (a floor opened again says none twice). */
// TODO: #2136 keep it across a reload (a reload within the window tells again).
const TOLD_SENT_TWICE = new Set<string>();

/**
 * TM-2126: the floor is told when a pull brings an earlier send by another tablet of dishes this
 * tablet's Enviar named; each send once.
 */
export function useSentTwiceWatch(
  floor: Floor | null,
  deviceId: string | null,
  onSentTwice: (tableId: string | null, name: string | null) => void,
): void {
  const said = useRef(onSentTwice);
  said.current = onSentTwice;
  useEffect(() => {
    if (floor === null) return;
    const found = sentTwiceByOthers(
      floorOrders(floor),
      floor.stations ?? [],
      deviceId,
      // TM-2153: this tablet's sends are stamped on the stamping clock, so the window reads it.
      stampNow(),
      TOLD_SENT_TWICE,
    );
    const last = found.at(-1);
    if (last !== undefined) said.current(last.tableId, firstName(floor.names[last.by]));
  }, [floor, deviceId]);
}

/**
 * #1294: a tablet idle on the floor is told when a pull brings a join another tablet made. What
 * the floor already held when it opened is old news.
 */
export function useFloorJoinWatch(
  floor: Floor,
  deviceId: string | null,
  onJoins: (tableIds: readonly string[]) => void,
): void {
  const known = useRef<KnownMarks | null>(null);
  const said = useRef(onJoins);
  said.current = onJoins;
  useEffect(() => {
    known.current ??= new Map();
    const tables = joinsByOthers(floor, known.current, deviceId);
    if (tables.length > 0) said.current(tables);
  }, [floor, deviceId]);
}

export function JoinNotice({ text }: { text: string | null }) {
  if (text === null) return null;
  return (
    <p className="pos-join-note" role="status" data-testid="join-notice">
      {text}
    </p>
  );
}
