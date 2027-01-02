import { useCallback, useEffect, useState } from 'react';
import { claimOrder, noteWhere } from '../../pin/resume';
import { usePosContext } from './PosContext';
import { SentToast, sentText, type SentNotice } from './SentToast';
import { ModulePlaceholder } from '../ModulePlaceholder';
import type { ModuleScreenProps } from '../types';
import { useSyncState } from '../../local/store';
import { S } from '../../strings';
import { PrintersScreen } from '../../print/PrintersScreen';
import { CashScreen } from './cash/CashScreen';
import { FloorScreen } from './floor/FloorScreen';
import { SoldOutNotice } from './floor/SoldOutNotice';
import { CocinaScreen } from './kitchen/CocinaScreen';
import { MineScreen } from './mine/MineScreen';
import { OrderScreen } from './order/OrderScreen';
import { TodayScreen } from './today/TodayScreen';
import { openRequest } from './openRequest';
import { QrToast } from './QrToast';
import { UndoChargeToast } from './UndoChargeToast';
import { DoubleChargeNotice } from './DoubleChargeNotice';
import { ReleasedToast, type ReleasedNotice } from './ReleasedToast';
import type { OrderTarget } from './useOrderActions';

/** The POS family (tables, cash), downloaded the first time one of its places opens. */
export default function PosModule(props: ModuleScreenProps) {
  if (props.moduleId === 'printers') return <PrintersPlace {...props} />;
  if (props.moduleId === 'kitchen') return <KitchenPlace {...props} />;
  if (props.moduleId === 'today') return <TodayPlace {...props} />;
  const floor = props.sections.some((s) => s.id === 'floor');
  const cash = props.sections.some((s) => s.id === 'cash');
  // Only a paired tablet holds a local database; the manager's browser has none.
  const paired = useSyncState().active;
  // The order being taken: it replaces the floor until the person goes back to the tables.
  // D27: an idle lock keeps the order the waiter had open for their own PIN.
  const staffId = usePosContext()?.staffId ?? '';
  const [ordering, setOrdering] = useState<OrderTarget | null>(() => claimOrder(staffId));
  useEffect(() => {
    // The sheets a tap opened with (Cobrar, Dividir) are not part of where the person was.
    noteWhere({ order: ordering === null ? null : { ...ordering, pay: false, split: false } });
    // TM-2108: the ready line leaves out the table she is inside.
    openRequest.noteInside(ordering?.tableId ?? null);
    return () => {
      noteWhere({ order: null });
      openRequest.noteInside(null);
    };
  }, [ordering]);
  const [fresh, setFresh] = useState(0);
  // TM-2108: "Ver mesa" on the ready line, from any screen: this one opens that table (or shows
  // the floor); a request made before it was on screen is taken as it mounts.
  const onFloor = floor && paired;
  useEffect(() => {
    if (!onFloor) return;
    const take = () => {
      const request = openRequest.take();
      if (request === null) return;
      setSentNotice(null);
      if (request === 'floor') {
        setOrdering(null);
        return;
      }
      setFresh((n) => n + 1);
      setOrdering(request);
    };
    take();
    return openRequest.subscribe(take);
  }, [onFloor]);
  // #1038: after "Enviar" the waiter is back on Mesas for 5 s with a way back to the table.
  const [sentNotice, setSentNotice] = useState<SentNotice | null>(null);
  const noticeGone = useCallback(() => {
    setSentNotice(null);
  }, []);
  // #1922: "Mesa 5 liberada · Deshacer", on the free table or back on Mesas.
  const [released, setReleased] = useState<ReleasedNotice | null>(null);
  const releasedGone = useCallback(() => {
    setReleased(null);
  }, []);
  const onReleased = useCallback((notice: ReleasedNotice) => {
    setReleased(notice);
    // The screen is the table as before its first dish: free, a tap away from a new bill.
    setFresh((n) => n + 1);
    setOrdering({ orderId: null, tableId: notice.tableId, tableLabel: notice.tableLabel });
  }, []);
  const reopenReleased = useCallback((target: OrderTarget) => {
    setFresh((n) => n + 1);
    setOrdering(target);
  }, []);
  const releasedToast = (
    <ReleasedToast notice={released} onGone={releasedGone} onOpen={reopenReleased} />
  );
  if (floor && paired && ordering !== null) {
    return (
      <>
        <OrderScreen
          key={fresh}
          target={ordering}
          headingLevel={props.headingLevel}
          onLeave={() => {
            setOrdering(null);
          }}
          onOpenAnother={(target) => {
            // D32: a new check on the table starts a new screen, not the closed order's state.
            setFresh((n) => n + 1);
            setOrdering(target);
          }}
          onSent={({ orderId, title, stations, rerouted, scheduled }) => {
            setSentNotice({
              // #2168: the way back opens no sheet either (Cobrar, Dividir, reopen-to-charge)
              target: { ...ordering, orderId, pay: false, split: false, reopenToPay: false },
              text:
                scheduled === undefined
                  ? sentText(title, stations, rerouted)
                  : S.pos.orderScreen.pickup.heldToast(title, scheduled),
            });
            setOrdering(null);
          }}
          onReleased={onReleased}
          onClosedAtZero={({ orderId, text }) => {
            // #1854: closed at $0.00 with one tap: back on Mesas, the toast says so and why.
            setSentNotice({
              target: { ...ordering, orderId, pay: false, split: false, reopenToPay: false },
              text,
            });
            setOrdering(null);
          }}
          onWalkedOut={({ orderId, text }) => {
            // #1994: "Se fue sin pagar" closed the bill: back on Mesas, the toast says what was recorded.
            setSentNotice({ target: { ...ordering, orderId, pay: false, split: false }, text });
            setOrdering(null);
          }}
        />
        <QrToast />
        <UndoChargeToast onOpen={setOrdering} />
        <DoubleChargeNotice />
        {releasedToast}
      </>
    );
  }
  const built: Record<string, React.ReactNode> = {};
  if (paired && floor) {
    built.floor = (
      <FloorScreen
        toKitchen={props.toModule?.('kitchen')}
        onOrder={(target) => {
          // Another order was opened: the toast's way back to the old one is gone.
          setSentNotice(null);
          setOrdering(target);
        }}
      />
    );
  }
  if (paired && cash) built.cash = <CashScreen />;
  if (paired && props.sections.some((s) => s.id === 'mine')) built.mine = <MineScreen />;
  return (
    <>
      <ModulePlaceholder {...props} built={built} />
      {paired && floor && <QrToast />}
      {paired && floor && <SoldOutNotice toKitchen={props.toModule?.('kitchen')} />}
      {paired && floor && <UndoChargeToast onOpen={setOrdering} />}
      {paired && floor && <DoubleChargeNotice />}
      {paired && floor && releasedToast}
      {paired && floor && (
        <SentToast
          notice={sentNotice}
          onGone={noticeGone}
          onBack={(target) => {
            setSentNotice(null);
            setOrdering(target);
          }}
        />
      )}
    </>
  );
}

/** TM-1407: the kitchen's tickets, a place of its own in the POS family. */
function KitchenPlace(props: ModuleScreenProps) {
  const paired = useSyncState().active;
  return <ModulePlaceholder {...props} built={paired ? { screen: <CocinaScreen /> } : {}} />;
}

/**
 * #1757 (proposed, "ventas-hoy"): a manager's sales of the day. It reads the server through the
 * tablet's PIN session, so it is built on a paired tablet only.
 */
function TodayPlace(props: ModuleScreenProps) {
  const paired = useSyncState().active;
  return <ModulePlaceholder {...props} built={paired ? { screen: <TodayScreen /> } : {}} />;
}

/** The printers of this tablet (#167): a place of its own in the POS family. */
function PrintersPlace(props: ModuleScreenProps) {
  return <ModulePlaceholder {...props} built={{ list: <PrintersScreen /> }} />;
}
