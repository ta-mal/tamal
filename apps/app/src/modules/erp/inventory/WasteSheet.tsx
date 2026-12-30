import { useState } from 'react';
import {
  type BaseUnit,
  type Ingredient,
  type MenuItem,
  type ReasonOption,
  newIdempotencyKey,
} from '@tamal/api-client';
import { useServerData } from '../../admin/kit';
import { INVENTORY_ES as T } from './inventoryStrings';
import {
  Amount,
  type Choice,
  Choose,
  Field,
  FormSheet,
  type InventoryAccess,
  Pick,
  sayWithUndo,
  useSave,
} from './kit';
import { big, haveText, type Item, micro, qtyText, unitsOf, wire, wireUnit } from './rules';

type Reason = keyof typeof T.merma.motivos;
const REASONS = Object.entries(T.merma.motivos) as [Reason, string][];

/** What can be thrown away. `have` only for what is bought: the rest has no stock of its own. */
interface Subject extends Choice {
  kind: 'ingredient' | 'menu_item';
  unit: BaseUnit;
  have: bigint | null;
}

/** "Merma": an ingredient, a preparation or a dish, how much, and why. */
export function WasteSheet({
  access,
  place,
  items,
  ingredients,
  onSaved,
  onClose,
}: {
  access: InventoryAccess;
  place: string;
  items: readonly Item[];
  ingredients: readonly Ingredient[];
  onSaved: () => void;
  onClose: () => void;
}) {
  const { api, onExpired } = access;
  const [id, setId] = useState<string | null>(null);
  const [qty, setQty] = useState('');
  const [unit, setUnit] = useState('');
  const [reason, setReason] = useState<Reason | null>(null);
  const [tried, setTried] = useState(false);
  const [key] = useState(newIdempotencyKey);
  const { saving, failure, save } = useSave(onExpired);
  // The menu says which dishes have a recipe, to every role. Without it: ingredients only.
  const { data: dishes } = useServerData<MenuItem[]>(
    () => api.listAll('listMenuItems', { query: { location_id: place } }),
    place,
    onExpired,
    '',
  );
  // The server refuses a reason the restaurant took out. "Otro" always works.
  const { data: kept } = useServerData<readonly ReasonOption[]>(
    async () => (await api.call('getSettings')).waste_reasons,
    place,
    onExpired,
    '',
  );
  const reasons = REASONS.filter(
    ([code]) => code === 'other' || kept === null || kept.some((r) => r.code === code),
  );

  const subjects: Subject[] = [
    ...items.map((i) => ({
      id: i.id,
      name: i.name,
      detail: haveText(i.have, i.unit),
      kind: 'ingredient' as const,
      unit: i.unit,
      have: i.have,
    })),
    ...ingredients
      .filter((i) => i.is_prepared === true && i.is_active !== false)
      .map((i) => ({
        id: i.id,
        name: i.name,
        detail: T.recetas.preparacion,
        kind: 'ingredient' as const,
        unit: i.base_unit,
        have: null,
      })),
    ...(dishes ?? [])
      .filter((d) => d.has_recipe === true)
      .map((d) => ({
        id: d.id,
        name: d.name,
        kind: 'menu_item' as const,
        unit: 'pza' as const,
        have: null,
      })),
  ];
  const chosen = subjects.find((s) => s.id === id) ?? null;
  const typed = micro(qty) ?? 0n;
  const base = unit === 'kg' || unit === 'L' ? typed * 1000n : typed;
  const have = chosen?.have ?? null;
  const there = have !== null && have > 0n ? have : 0n;

  const submit = () => {
    setTried(true);
    if (chosen === null || base === 0n || reason === null) return;
    save(async () => {
      const made = await api.call('createWaste', {
        body: {
          location_id: place,
          subject_kind: chosen.kind,
          subject_id: chosen.id,
          qty: wire(typed),
          unit: wireUnit(unit),
          reason_code: reason,
        },
        idempotencyKey: key,
      });
      sayWithUndo(
        T.avisos.mermaGuardada(qtyText(base, chosen.unit), chosen.name),
        T.avisos.mermaDeshecha,
        () => api.call('undoWaste', { path: { id: made.id } }),
        onSaved,
      );
      onSaved();
      onClose();
    });
  };

  return (
    <FormSheet
      title={T.merma.titulo}
      main={T.merma.guardar}
      dirty={qty !== '' || reason !== null}
      saving={saving}
      failure={failure}
      onSubmit={submit}
      onClose={onClose}
    >
      <Choose
        label={T.merma.insumo}
        find={T.merma.buscar}
        choices={subjects}
        chosen={chosen}
        onPick={(next) => {
          setId(next);
          setQty('');
          setUnit(big(subjects.find((s) => s.id === next)?.unit ?? 'pza'));
        }}
        error={tried && chosen === null ? T.errores.insumo : undefined}
      />
      {chosen !== null && (
        <>
          <Field
            label={T.merma.cantidad}
            error={tried && base === 0n ? T.errores.cantidad : undefined}
            hint={
              have !== null && base > there
                ? T.errores.mermaMayor(qtyText(there, chosen.unit))
                : undefined
            }
          >
            <Amount
              label={T.merma.cantidad}
              units={unitsOf(chosen.unit)}
              unit={unit}
              onUnit={setUnit}
              value={qty}
              onValue={setQty}
              invalid={tried && base === 0n}
            />
          </Field>
          <Field
            label={T.merma.motivo}
            error={tried && reason === null ? T.errores.motivo : undefined}
          >
            <Pick
              label={T.merma.motivo}
              options={reasons}
              value={reason}
              onChange={setReason}
              invalid={tried && reason === null}
            />
          </Field>
        </>
      )}
    </FormSheet>
  );
}
