import { type SyntheticEvent, useEffect, useId, useRef, useState } from 'react';
import {
  type ApiClient,
  isApiError,
  type Location,
  type MenuCategory,
  type MenuItem,
  type MenuItemCreate,
  type ModifierGroup,
  type Station,
} from '@tamal/api-client';
import { S } from '../../strings';
import { Spinner } from '../../ui/Shell';
import { DishInfoFields } from './DishInfoFields';
import { GroupPicker } from './GroupPicker';
import { SoldOut } from './SoldOut';
import {
  centsToPesos,
  inOrder,
  afterAvailability,
  afterDishRefusal,
  createBody,
  duplicateBody,
  formatCents,
  type ItemErrors,
  type ItemForm as Form,
  MAX_NAME,
  mergeFresh,
  normRate,
  ratePercent,
  taxChoices,
  updateBody,
  validateItem,
} from './menuForm';

const NEW_CATEGORY = '__new__';

interface Props {
  api: ApiClient;
  /** The dish being edited; none for a new one. */
  item: MenuItem | null;
  /** Every category, archived ones too: an archived one is offered only to the dish still in it. */
  categories: readonly MenuCategory[];
  /** The active modifier groups a dish can ask. */
  groups: readonly ModifierGroup[];
  locations: readonly Location[];
  /** True when the account is limited to the locations it sees (`Me.all_locations` false). */
  limited: boolean;
  /** The active stations of the restaurant's one location. */
  stations: readonly Station[];
  /** Saved, duplicated or archived: the list reloads and says so. `open` is the dish to edit next. */
  /**
   * `listed`: what the list shows before it reloads: the dish as the server now has it (saved,
   * made or copied), or `{ removed }` for an archived one (#782).
   */
  onDone: (notice: string, open?: MenuItem, listed?: MenuItem | { removed: string }) => void;
  onCancel: () => void;
  /** The dish's sold-out mark changed: the list reloads, the form stays open. */
  onChanged: (notice: string) => void;
  /** A category was made inside this form: the list of categories grows. */
  onCategory: (made: MenuCategory) => void;
}

function words(error: unknown, fallback: string): string {
  return isApiError(error) && !error.unreachable ? error.messageEs : fallback;
}

/** `perLocation` is true with exactly one location in sight: tax and station are per location,
 * so with several the form leaves both alone (it would show one location's and write all). */
function start(item: MenuItem | null, perLocation: boolean): Form {
  const own = perLocation
    ? {
        taxRate: item === null ? '' : normRate(item.tax_rate),
        stationId: item?.station_id ?? '',
      }
    : {};
  return item === null
    ? { name: '', categoryId: '', price: '', groupIds: [], description: '', allergens: [], ...own }
    : {
        name: item.name,
        categoryId: item.category_id,
        price: centsToPesos(item.price),
        groupIds: item.modifier_group_ids ?? [],
        // #1544: what the dish has and its allergens
        description: item.description ?? '',
        allergens: inOrder(item.allergens ?? []),
        // #750: an open-price dish has a floor to set; any other has none to show.
        ...(item.open_price === true
          ? { minPrice: item.min_price != null ? centsToPesos(item.min_price) : '' }
          : {}),
        ...own,
      };
}

/**
 * Create or edit one dish. Only a name, a category and a price are asked for (#158): the
 * rest of the contract's fields keep their defaults, or what the dish already has.
 */
export function ItemForm({
  api,
  item,
  categories,
  groups,
  locations,
  limited,
  stations,
  onDone,
  onCancel,
  onChanged,
  onCategory,
}: Props) {
  const id = useId();
  // Tax and station are per location: their fields show with exactly one location in sight,
  // and what they write is for that location.
  // TODO: #158 tax and station per location when the restaurant has several.
  const place = locations.length === 1 ? (locations[0]?.id ?? null) : null;
  const [form, setForm] = useState<Form>(() => start(item, place !== null));
  const [newCategory, setNewCategory] = useState('');
  const [errors, setErrors] = useState<ItemErrors & { newCategory?: true }>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const name = useRef<HTMLInputElement>(null);
  const creatingCategory = form.categoryId === NEW_CATEGORY;
  // The item the form last read: a conflict reloads it and keeps working from the new version.
  const [current, setCurrent] = useState(item);

  // TM-820: a dish's price can differ per location. With several locations an existing dish's
  // price is edited for "all" ('') or for one location, and the form says which. `priceSeen` is
  // the dish as that location sells it; the price field is for it until another is picked.
  const priceChoice = current !== null && locations.length > 1;
  const [priceAt, setPriceAt] = useState('');
  const [priceSeen, setPriceSeen] = useState<MenuItem | null>(null);
  const [priceBusy, setPriceBusy] = useState(false);
  const priceRun = useRef(0);
  const [rereading, setRereading] = useState(false);
  // The price field was typed in since the place was last picked.
  const [priceTyped, setPriceTyped] = useState(false);
  const priceName = locations.find((l) => l.id === priceAt)?.name ?? null;
  // The dish with the price the form shows: what a save compares against.
  const priced = (c: MenuItem): MenuItem =>
    priceAt !== '' && priceSeen !== null ? { ...c, price: priceSeen.price } : c;

  async function pickPriceLocation(next: string) {
    if (current === null) return;
    priceRun.current += 1;
    const run = priceRun.current;
    keys.current = {};
    setPriceAt(next);
    setPriceTyped(false);
    setProblem(null);
    setErrors({});
    if (next === '') {
      setPriceSeen(null);
      setPriceBusy(false);
      setForm((f) => ({ ...f, price: centsToPesos(current.price) }));
      return;
    }
    setPriceBusy(true);
    try {
      const there = await api.call('getMenuItem', {
        path: { id: current.id },
        query: { location_id: next },
      });
      if (run !== priceRun.current) return;
      setPriceSeen(there);
      setForm((f) => ({ ...f, price: centsToPesos(there.price) }));
    } catch (error) {
      if (run !== priceRun.current) return;
      // Back to every location's price: the form never shows one place's price for another.
      setPriceAt('');
      setPriceSeen(null);
      setForm((f) => ({ ...f, price: centsToPesos(current.price) }));
      setProblem(words(error, S.menu.priceReadError));
    } finally {
      if (run === priceRun.current) setPriceBusy(false);
    }
  }

  useEffect(() => {
    name.current?.focus();
  }, []);

  // One key per attempt at a create, kept while it is retried with the same data, so an answer
  // lost on the way cannot make two dishes; any edit of the form makes a new attempt.
  const keys = useRef<{
    item?: string;
    category?: string;
    copy?: string;
    itemHere?: string;
    copyHere?: string;
  }>({});
  const keyOf = (kind: 'item' | 'category' | 'copy' | 'itemHere' | 'copyHere'): string =>
    (keys.current[kind] ??= crypto.randomUUID());

  // A limited account that sees several locations is asked which one the dish is for (TM-765).
  // `choose` says which action was refused: "Duplicar" must be pressed again, not "Guardar".
  const [choose, setChoose] = useState<'item' | 'copy' | null>(null);
  const [chosen, setChosen] = useState('');
  // The picker shows the refusal as an error until a location is picked.
  const [placeMissing, setPlaceMissing] = useState(false);
  const picker = useRef<HTMLSelectElement>(null);
  // Counts the refusals: each one returns focus to the picker, also a repeat with it already shown.
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (choose !== null) picker.current?.focus();
  }, [choose, asked]);
  const placeNeeded = (kind: 'item' | 'copy') => {
    setAsked((n) => n + 1);
    setPlaceMissing(true);
    setProblem(kind === 'copy' ? S.menu.placeNeededCopy : S.menu.placeNeeded);
  };

  /**
   * A dish for every location first. An account limited to some locations is refused (403)
   * that: with one location in sight the dish is made for it; with several the form asks which
   * (the API takes one `location_id`, not a list) and returns null. The server decides, so a
   * one-location restaurant's manager keeps making dishes for every location (TM-743, TM-765).
   */
  async function makeDish(
    plain: () => MenuItemCreate,
    here: (locationId: string) => MenuItemCreate,
    kind: 'item' | 'copy',
  ): Promise<{ made: MenuItem; place: string | null } | null> {
    const hereKey = kind === 'item' ? 'itemHere' : 'copyHere';
    const pick = locations.find((l) => l.id === chosen);
    if (choose !== null && pick === undefined) {
      placeNeeded(kind);
      return null;
    }
    if (pick !== undefined) {
      const made = await api.call('createMenuItem', {
        body: here(pick.id),
        idempotencyKey: keyOf(hereKey),
      });
      return { made, place: pick.name };
    }
    try {
      const made = await api.call('createMenuItem', {
        body: plain(),
        idempotencyKey: keyOf(kind),
      });
      return { made, place: null };
    } catch (error) {
      if (!isApiError(error) || error.status !== 403) throw error;
      const next = afterDishRefusal(!limited, locations);
      if (next.k === 'none') throw error;
      if (next.k === 'choose') {
        setChoose(kind);
        placeNeeded(kind);
        return null;
      }
      const made = await api.call('createMenuItem', {
        body: here(next.place.id),
        idempotencyKey: keyOf(hereKey),
      });
      return { made, place: next.place.name };
    }
  }

  function set(change: Partial<Form>) {
    keys.current = {};
    setForm((f) => ({ ...f, ...change }));
    setErrors({});
    setProblem(null);
  }

  /** Someone else changed the dish: read it again (also as the picked location sells it) and
   * keep working from it; the form keeps what was typed and takes every field not touched. */
  async function rereadDish(read: MenuItem) {
    // The place cannot be changed while the dish is read again: the answer is merged for the
    // place that was showing.
    setRereading(true);
    try {
      const fresh = await api.call('getMenuItem', { path: { id: read.id } });
      const here =
        priceAt === ''
          ? fresh
          : await api.call('getMenuItem', {
              path: { id: read.id },
              query: { location_id: priceAt },
            });
      setCurrent(fresh);
      if (priceAt !== '') setPriceSeen(here);
      // A price retyped as the one read is replaced by the re-read one, so it is no longer
      // "typed again" and the next save does not write the re-read price to every location.
      // A price typed that differs from the one read is kept by the merge, and stays "typed".
      if (form.price === centsToPesos(priced(read).price)) setPriceTyped(false);
      setForm((typed) => mergeFresh(priced(read), here, typed));
    } finally {
      setRereading(false);
    }
  }

  async function save(e: SyntheticEvent) {
    e.preventDefault();
    const found: ItemErrors & { newCategory?: true } = validateItem(
      creatingCategory ? { ...form, categoryId: 'x' } : form,
    );
    if (creatingCategory && newCategory.trim() === '') found.newCategory = true;
    if (Object.keys(found).length > 0) {
      setErrors(found);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      let categoryId = form.categoryId;
      if (creatingCategory) {
        let made: MenuCategory;
        try {
          made = await api.call('createMenuCategory', {
            body: { name: newCategory.trim() },
            idempotencyKey: keyOf('category'),
          });
        } catch (error) {
          // A category is every location's: a limited account is refused it (TM-765).
          if (limited && isApiError(error) && error.status === 403) {
            setProblem(S.menu.categoryLimited);
            return;
          }
          throw error;
        }
        onCategory(made);
        categoryId = made.id;
        setForm((f) => ({ ...f, categoryId: made.id }));
        setNewCategory('');
      }
      const ready = { ...form, categoryId };
      if (current === null) {
        const result = await makeDish(
          () => createBody(ready),
          (locationId) => createBody(ready, locationId),
          'item',
        );
        if (result === null) return;
        const { made, place: only } = result;
        onDone(
          only === null ? S.menu.created(made.name) : S.menu.createdHere(made.name, only),
          undefined,
          made,
        );
        return;
      }
      const body = updateBody(
        priced(current),
        ready,
        place,
        priceChoice && priceAt !== '' ? priceAt : null,
        priceChoice && priceAt === '' && priceTyped,
      );
      if (body === null) {
        const copyHint = chosen === '' ? S.menu.pressDuplicate : S.menu.pressDuplicatePicked;
        setProblem(choose === 'copy' ? copyHint : S.menu.nothingChanged);
        return;
      }
      const saved = await api.call('updateMenuItem', { path: { id: current.id }, body });
      if ('location_id' in body && 'price' in body && priceName !== null) {
        // The row's price is the list's, not this location's: the list reloads to show its own.
        onDone(S.menu.savedPriceAt(saved.name, priceName, formatCents(body.price ?? 0)));
        return;
      }
      onDone(S.menu.saved(saved.name), undefined, saved);
    } catch (error) {
      setProblem(words(error, S.menu.saveError));
      if (current !== null && isApiError(error) && error.code === 'version_conflict') {
        try {
          await rereadDish(current);
          setProblem(S.menu.changedMeanwhile);
        } catch {
          // The first message stands.
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function duplicate() {
    if (current === null) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await makeDish(
        () => duplicateBody(current),
        (locationId) => duplicateBody(current, locationId),
        'copy',
      );
      if (result === null) return;
      const { made: copy, place: only } = result;
      onDone(
        only === null ? S.menu.duplicated(copy.name) : S.menu.duplicatedHere(copy.name, only),
        copy,
        copy,
      );
    } catch (error) {
      setProblem(words(error, S.menu.saveError));
    } finally {
      setBusy(false);
    }
  }

  async function archive() {
    if (current === null) return;
    setBusy(true);
    setProblem(null);
    try {
      await api.call('archiveMenuItem', { path: { id: current.id } });
      onDone(S.menu.archived(current.name), undefined, { removed: current.id });
    } catch (error) {
      setConfirming(false);
      setProblem(words(error, S.menu.saveError));
    } finally {
      setBusy(false);
    }
  }

  const title = current === null ? S.menu.createTitle : S.menu.editTitle;
  return (
    <form
      className="card card-glass stack menu-form"
      aria-labelledby={`${id}-title`}
      onSubmit={(e) => {
        void save(e);
      }}
      noValidate
    >
      <h3 id={`${id}-title`} className="pane-title">
        {title}
      </h3>
      <div className="field">
        <label htmlFor={`${id}-name`}>{S.menu.name}</label>
        <input
          id={`${id}-name`}
          ref={name}
          value={form.name}
          maxLength={MAX_NAME}
          autoComplete="off"
          aria-invalid={errors.name === true}
          aria-describedby={errors.name === true ? `${id}-name-error` : undefined}
          onChange={(e) => {
            set({ name: e.target.value });
          }}
        />
        {errors.name === true && (
          <span id={`${id}-name-error`} className="field-error">
            {S.menu.nameError}
          </span>
        )}
      </div>
      {priceChoice && (
        <div className="field">
          <label htmlFor={`${id}-price-at`}>{S.menu.priceAtLabel}</label>
          <select
            id={`${id}-price-at`}
            value={priceAt}
            disabled={busy || rereading}
            aria-describedby={`${id}-price-at-hint`}
            onChange={(e) => {
              void pickPriceLocation(e.target.value);
            }}
          >
            <option value="">{S.menu.priceAtAll}</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
          <span id={`${id}-price-at-hint`} className="hint" role="status">
            {priceBusy
              ? S.menu.priceReading
              : priceName === null
                ? S.menu.priceAtAllHint
                : S.menu.priceAtHint(priceName)}
          </span>
        </div>
      )}
      <div className="menu-form-row">
        <div className="field">
          <label htmlFor={`${id}-category`}>{S.menu.category}</label>
          <select
            id={`${id}-category`}
            value={form.categoryId}
            aria-invalid={errors.category === true}
            aria-describedby={errors.category === true ? `${id}-category-error` : undefined}
            onChange={(e) => {
              set({ categoryId: e.target.value });
            }}
          >
            <option value="">{S.menu.pickCategory}</option>
            {categories
              .filter((c) => c.is_active !== false || c.id === item?.category_id)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.is_active === false ? S.menu.categoryArchived(c.name) : c.name}
                </option>
              ))}
            <option value={NEW_CATEGORY}>＋ {S.menu.newCategory}</option>
          </select>
          {errors.category === true && (
            <span id={`${id}-category-error`} className="field-error">
              {S.menu.categoryError}
            </span>
          )}
        </div>
        <div className="field">
          <label htmlFor={`${id}-price`}>
            {priceName === null ? S.menu.price : S.menu.priceIn(priceName)}
          </label>
          <div className="money-input">
            <span aria-hidden="true">$</span>
            <input
              id={`${id}-price`}
              inputMode="decimal"
              autoComplete="off"
              disabled={priceBusy}
              value={form.price}
              aria-invalid={errors.price === true}
              aria-describedby={`${id}-price-hint`}
              onChange={(e) => {
                setPriceTyped(true);
                set({ price: e.target.value });
              }}
            />
          </div>
          <span id={`${id}-price-hint`} className={errors.price === true ? 'field-error' : 'hint'}>
            {errors.price === true ? S.menu.priceError : S.menu.priceHint}
          </span>
        </div>
      </div>
      {form.minPrice !== undefined && (
        <div className="field">
          <label htmlFor={`${id}-minprice`}>{S.menu.minPrice}</label>
          <div className="money-input">
            <span aria-hidden="true">$</span>
            <input
              id={`${id}-minprice`}
              inputMode="decimal"
              autoComplete="off"
              value={form.minPrice}
              aria-invalid={errors.minPrice === true}
              aria-describedby={`${id}-minprice-hint`}
              onChange={(e) => {
                set({ minPrice: e.target.value });
              }}
            />
          </div>
          <span
            id={`${id}-minprice-hint`}
            className={errors.minPrice === true ? 'field-error' : 'hint'}
          >
            {errors.minPrice === true ? S.menu.minPriceError : S.menu.minPriceHint}
          </span>
        </div>
      )}
      <DishInfoFields
        description={form.description ?? ''}
        allergens={form.allergens ?? []}
        invalid={errors.description === true}
        onChange={set}
      />

      {choose !== null && (
        <div className="field">
          <label htmlFor={`${id}-place`}>{S.menu.placeLabel}</label>
          <select
            id={`${id}-place`}
            ref={picker}
            value={chosen}
            aria-invalid={placeMissing && chosen === ''}
            aria-describedby={placeMissing && problem !== null ? `${id}-problem` : undefined}
            onChange={(e) => {
              keys.current = {};
              setChosen(e.target.value);
              setPlaceMissing(false);
              setProblem(null);
            }}
          >
            <option value="">{S.menu.placePick}</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {creatingCategory && (
        <div className="field">
          <label htmlFor={`${id}-newcat`}>{S.menu.newCategoryName}</label>
          <input
            id={`${id}-newcat`}
            value={newCategory}
            maxLength={MAX_NAME}
            autoComplete="off"
            aria-invalid={errors.newCategory === true}
            onChange={(e) => {
              keys.current = {};
              setNewCategory(e.target.value);
              setErrors({});
            }}
          />
          {errors.newCategory === true && <span className="field-error">{S.menu.nameError}</span>}
        </div>
      )}
      {place !== null && (
        <div className="menu-form-row">
          <div className="field">
            <label htmlFor={`${id}-tax`}>{S.menu.tax}</label>
            <select
              id={`${id}-tax`}
              value={form.taxRate ?? ''}
              aria-describedby={`${id}-tax-hint`}
              onChange={(e) => {
                set({ taxRate: e.target.value });
              }}
            >
              {taxChoices(current === null ? null : current.tax_rate).map((c) => (
                <option key={c.value} value={c.value}>
                  {c.value === ''
                    ? S.menu.taxDefault
                    : S.menu.taxOption(c.percent ?? ratePercent(c.value))}
                </option>
              ))}
            </select>
            <span id={`${id}-tax-hint`} className="hint">
              {S.menu.taxHint}
            </span>
          </div>
          <div className="field">
            <label htmlFor={`${id}-station`}>{S.menu.station}</label>
            <select
              id={`${id}-station`}
              value={form.stationId ?? ''}
              aria-describedby={`${id}-station-hint`}
              onChange={(e) => {
                set({ stationId: e.target.value });
              }}
            >
              <option value="">{S.menu.stationNone}</option>
              {stations.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
              {form.stationId !== undefined &&
                form.stationId !== '' &&
                !stations.some((s) => s.id === form.stationId) && (
                  <option value={form.stationId}>{S.menu.stationArchived}</option>
                )}
            </select>
            <span id={`${id}-station-hint`} className="hint">
              {S.menu.stationHint}
            </span>
          </div>
        </div>
      )}
      <GroupPicker
        groups={groups}
        selected={form.groupIds ?? []}
        onChange={(groupIds) => {
          set({ groupIds });
        }}
      />
      {current !== null && (
        <SoldOut
          api={api}
          item={current}
          locations={locations}
          onStale={async () => {
            await rereadDish(current);
          }}
          onSaved={(saved, notice) => {
            setCurrent((c) => (c === null ? c : afterAvailability(c, saved)));
            onChanged(notice);
          }}
        />
      )}
      {problem !== null && (
        <p id={`${id}-problem`} className="notice notice-error" role="alert">
          {problem}
        </p>
      )}
      {confirming && current !== null ? (
        <div className="tablet-confirm" role="alertdialog" aria-labelledby={`${id}-ask`}>
          <strong id={`${id}-ask`} className="tablet-confirm-title">
            {S.menu.archiveTitle(current.name)}
          </strong>
          <p className="tablet-confirm-body">{S.menu.archiveBody}</p>
          <div className="row">
            <button
              type="button"
              className="btn btn-destructive btn-pos"
              disabled={busy}
              onClick={() => {
                void archive();
              }}
            >
              {busy && <Spinner />}
              {S.menu.archiveYes}
            </button>
            <button
              type="button"
              className="btn btn-outline btn-pos"
              onClick={() => {
                setConfirming(false);
              }}
            >
              {S.menu.cancel}
            </button>
          </div>
        </div>
      ) : (
        <div className="row menu-form-actions">
          <button type="submit" className="btn btn-primary btn-pos" disabled={busy || priceBusy}>
            {busy && <Spinner />}
            {current === null ? S.menu.create : S.menu.save}
          </button>
          <button type="button" className="btn btn-outline btn-pos" onClick={onCancel}>
            {S.menu.cancel}
          </button>
          {current !== null && (
            <>
              <button
                type="button"
                className="btn btn-outline btn-pos"
                disabled={busy}
                onClick={() => {
                  void duplicate();
                }}
              >
                {S.menu.duplicate}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-pos menu-archive"
                disabled={busy}
                onClick={() => {
                  setConfirming(true);
                }}
              >
                {S.menu.archive}
              </button>
            </>
          )}
        </div>
      )}
    </form>
  );
}
