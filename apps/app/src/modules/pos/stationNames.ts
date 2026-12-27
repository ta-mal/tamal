import type { OrderLine, Station } from '@tamal/api-client';
import { lineStationsOf } from '../../local/comboParts';
import { S } from '../../strings';

/** Names in a sentence: "Cocina", "Cocina y Barra", "Cocina, Barra y Bar 2". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} y ${names.at(-1) ?? ''}`;
}

/** Names that run on inside a sentence ("avísale a barra a mano"): the station's name in lower case. */
export function joinNamesLower(names: readonly string[]): string {
  return joinNames(names.map((name) => name.toLowerCase()));
}

/**
 * The second line of the Enviar button: where it goes, or which station has no printer here
 * (the flag is the news, so it comes first and replaces the names of the stations that print).
 */
export function sendToLine(to: { names: readonly string[]; noPrinter: readonly string[] }): string {
  if (to.noPrinter.length === 0) return S.pos.ticket.sendTo(joinNames(to.names));
  if (to.noPrinter.length >= to.names.length) {
    return S.pos.ticket.sendNoPrinterAll(joinNames(to.names));
  }
  return S.pos.ticket.sendNoPrinter(joinNames(to.noPrinter));
}

/**
 * TM-1451: where "Enviar" will take these unsent lines, in the order the stations are listed, and
 * which of those stations has no printer on this device. A dish with no station goes where the
 * send puts it: the first kitchen station, else the first one (as `sendOrder` does).
 */
export function sendTargets(
  lines: readonly Pick<OrderLine, 'station_id' | 'modifiers'>[],
  stations: readonly Station[],
  prints: (stationId: string) => boolean,
): { names: string[]; noPrinter: string[] } {
  const fallback = stations.find((s) => s.kind === 'kitchen') ?? stations[0];
  // #1725: a combo goes to each station of its parts ("Cocina y Barra").
  const wanted = new Set(
    lines.flatMap((line) => lineStationsOf(line, stations, fallback?.id ?? null)),
  );
  const found = stations.filter((s) => wanted.has(s.id));
  return {
    names: found.map((s) => s.name),
    noPrinter: found.filter((s) => !prints(s.id)).map((s) => s.name),
  };
}
