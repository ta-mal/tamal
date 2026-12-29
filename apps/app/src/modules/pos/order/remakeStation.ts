import type { OrderLine, Station } from '@tamal/api-client';
import type { RemakeDishInput } from '../../../local/orderStore';
import { S } from '../../../strings';

/**
 * #1757 (waiter loop r36): the name of the station a remake goes to when it is not a kitchen
 * ("Barra"); null for a kitchen or a station the tablet does not know, which keeps "cocina".
 */
export function remakeStationName(
  line: Pick<OrderLine, 'station_id'>,
  stationId: string | null | undefined,
  stations: readonly Station[],
): string | null {
  const at = stations.find((s) => s.id === (stationId ?? line.station_id));
  return at === undefined || at.kind === 'kitchen' ? null : at.name;
}

/** #1757: the toast once a remake is saved, naming the bar when it went there. */
export function remakeToast(
  line: Pick<OrderLine, 'station_id'>,
  input: Pick<RemakeDishInput, 'stationId'>,
  stations: readonly Station[],
): string {
  const name = remakeStationName(line, input.stationId, stations);
  return name === null ? S.pos.remake.sentToast : S.pos.remake.sentToastTo(name);
}

/**
 * #2095: the note on a closed bill once a remake is saved: it went, and the bill stays paid. A
 * closed bill that still owes (`owes`, #1988's "Falta cobrar") is not called paid.
 */
export function closedRemakeNote(
  line: Pick<OrderLine, 'station_id'>,
  input: Pick<RemakeDishInput, 'stationId'>,
  stations: readonly Station[],
  owes: boolean,
): string {
  const name = remakeStationName(line, input.stationId, stations);
  const sent = name === null ? S.pos.remake.sentClosed : S.pos.remake.sentClosedTo(name);
  return owes ? sent : `${sent} ${S.pos.remake.stillPaid}`;
}
