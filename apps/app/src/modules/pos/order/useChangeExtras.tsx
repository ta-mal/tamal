import { hasPermission, type MenuItem, type OrderLine } from '@tamal/api-client';
import { type ReactNode, useCallback, useState } from 'react';
import { changeable } from '../../../local/changeExtras';
import { PosError } from '../../../local/orderStore';
import type { Catalog } from '../../../local/queries';
import type { PosContextValue } from '../PosContext';
import { messageOf, type OrderActions } from '../useOrderActions';
import { ChangePinSheet } from './ChangePinSheet';
import { changeOptions, extrasDelta } from './changeExtrasSheet';
import type { Choice, ItemSheetTarget } from './ItemSheet';
import { rulesOf } from './modifiers';

interface Asking {
  line: OrderLine;
  options: { optionId: string; qty?: number }[];
  drop: number;
}

/**
 * #1831 (proposed, recommended default "cambiar-extras", waiter loop r53, design 08 section 5.6):
 * "Cambiar extras" on a sent dish. Tap the dish, "Cambiar extras", tick or untick, "Enviar
 * cambio": 4 taps. The extras sheet opens with the dish's extras ticked; a lower price asks a
 * manager's PIN (a person who holds `pos.void` is not asked), a higher or equal one asks nothing.
 */
export function useChangeExtras(input: {
  catalog: Catalog | null;
  items: ReadonlyMap<string, MenuItem>;
  pos: PosContextValue | null;
  actions: Pick<OrderActions, 'changeExtrasSent'>;
  /** Opens the extras sheet. */
  openSheet: (target: ItemSheetTarget | null) => void;
  /** Says what went wrong on the ticket. */
  onError: (text: string) => void;
}): {
  canChange: (line: OrderLine) => boolean;
  open: (line: OrderLine) => void;
  submit: (choice: Choice, target: ItemSheetTarget) => void;
  pinSheet: ReactNode;
} {
  const { catalog, items, pos, actions, openSheet, onError } = input;
  const [asking, setAsking] = useState<Asking | null>(null);

  const rulesFor = useCallback(
    (line: OrderLine) => {
      const item = items.get(line.menu_item_id);
      if (item === undefined || catalog === null) return null;
      return { item, rules: rulesOf(item, catalog.groups) };
    },
    [catalog, items],
  );

  const canChange = useCallback(
    (line: OrderLine) =>
      changeable(line) && (rulesFor(line)?.rules.some((rule) => rule.min === 0) ?? false),
    [rulesFor],
  );

  const open = useCallback(
    (line: OrderLine) => {
      const found = rulesFor(line);
      if (found === null) return;
      openSheet({
        ...found,
        mode: 'extras',
        editing: { rowKey: line.id, line },
        sentChange: true,
      });
    },
    [rulesFor, openSheet],
  );

  const submit = useCallback(
    (choice: Choice, target: ItemSheetTarget) => {
      const line = target.editing?.line;
      openSheet(null);
      if (line === undefined) return;
      const options = changeOptions(line, target.rules, choice.options);
      const drop = Math.max(0, -extrasDelta(line, target.rules, choice.options));
      const own = pos !== null && hasPermission(pos.permissions, 'pos.void');
      if (drop > 0 && !own) {
        setAsking({ line, options, drop });
        return;
      }
      actions.changeExtrasSent(line, { options, authorizer: null }).catch((error: unknown) => {
        // The tablet's staff list can say otherwise than the screen: a manager's PIN takes over.
        const needsPin =
          error instanceof PosError &&
          (error.code === 'approver_not_allowed' || error.code === 'authorization_needed');
        if (needsPin) setAsking({ line, options, drop: Math.max(drop, 1) });
        else onError(messageOf(error));
      });
    },
    [actions, openSheet, onError, pos],
  );

  const pinSheet =
    asking !== null && pos !== null ? (
      <ChangePinSheet
        line={asking.line}
        drop={asking.drop}
        authority={pos.authority}
        onClose={() => {
          setAsking(null);
        }}
        onConfirm={async (authorizer) => {
          await actions.changeExtrasSent(asking.line, { options: asking.options, authorizer });
          setAsking(null);
        }}
      />
    ) : null;

  return { canChange, open, submit, pinSheet };
}
