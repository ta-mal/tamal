import { type SyntheticEvent, useEffect, useId, useRef, useState } from 'react';
import {
  type ApiClient,
  isApiError,
  type Location,
  type MenuCategory,
  type MenuItem,
  type MenuItemCreate,
  type MenuItemUpdate,
  type ModifierGroup,
  type Station,
} from '@tamal/api-client';
import { S } from '../../strings';
import { Spinner } from '../../ui/Shell';
import { SlidePanel } from '../../ui/SlidePanel';
import { SlideTabs } from '../../ui/SlideTabs';
import { DishInfoFields } from './DishInfoFields';
import { GroupPicker } from './GroupPicker';
import { SoldOut } from './SoldOut';
import {
  afterDishRefusal,
  availabilityBody,
  centsToPesos,
  copyName,
  createBody,
  formatCents,
  inOrder,
  type ItemErrors,
  type ItemForm as Form,
  type Mark,
  markOf,
  markPending,
  MAX_NAME,
  mergeFresh,
  mergeMark,
  nameTaken,
  normRate,
  ratePercent,
  sameMark,
  taxChoices,
  updateBody,
  validateItem,
} from './menuForm';

const NEW_CATEGORY = '__new__';

/** The panel's sections. TODO: #2066 "Receta". */
const TABS = [{ value: 'info', label: S.menu.tabInfo }] as const;

interface Props {
  api: ApiClient;
  /** The dish being edited; none for a new one. */
  item: MenuItem | null;
  /** The dish a new one starts as a copy of; nothing is made until it is saved. */
  source: MenuItem | null;
  /** The whole menu: a name is not used twice. */
  menu: readonly MenuItem[];
  /** Every category, archived ones too: an archived one is offered only to the dish still in it. */
  categories: readonly MenuCategory[];
  /** The active modifier groups a dish can ask. */
  groups: readonly ModifierGroup[];
  locations: readonly Location[];
  /** True when the account is limited to the locations it sees (`Me.all_locations` false). */
  limited: boolean;
  /** The active stations of the restaurant's one location. */
  stations: readonly Station[];
  /**
   * Saved or archived: the panel closes, the list reloads and says so. `listed` is what the list
   * shows before it reloads: the dish as the server now has it, or `{ removed }` for an archived
   * one (#782).
   */
  onDone: (notice: string, listed?: MenuItem | { removed: string }) => void;
  onClose: () => void;
  /** Open a new dish that starts as a copy of this one. */
  onDuplicate: (source: MenuItem) => void;
  /** Part of a save went in (the dish, not its sold-out mark): the list reloads, the panel stays. */
  onChanged: () => void;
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

/** A copy starts as the dish it comes from, with another name. */
function startCopy(source: MenuItem, perLocation: boolean, categories: Props['categories']): Form {
  const form = start(source, perLocation);
  const offered = categories.some((c) => c.id === source.category_id && c.is_active !== false);
  return {
    ...form,
    name: copyName(source.name),
    categoryId: offered ? source.category_id : '',
  };
}

/** Field by field: a form read again after a conflict has its keys in another order. */
const same = (a: Form, b: Form) =>
  (Object.keys({ ...a, ...b }) as (keyof Form)[]).every(
    (key) => JSON.stringify(a[key]) === JSON.stringify(b[key]),
  );

/**
 * One dish in a panel over the menu: create it, edit it, archive it or start a copy of it. Only
 * a name, a category and a price are asked for (#158): the rest of the contract's fields keep
 * their defaults, or what the dish already has.
 */
export function DishPanel({
  api,
  item,
  source,
  menu,
  categories,
  groups,
  locations,
  limited,
  stations,
  onDone,
  onClose,
  onDuplicate,
  onChanged,
  onCategory,
}: Props) {
  const id = useId();
  // Tax and station are per location: their fields show with exactly one location in sight,
  // and what they write is for that location.
  // TODO: #158 tax and station per location when the restaurant has several.
  const place = locations.length === 1 ? (locations[0]?.id ?? null) : null;
  const [opened] = useState<Form>(() =>
    source === null ? start(item, place !== null) : startCopy(source, place !== null, categories),
  );
  const [form, setForm] = useState<Form>(opened);
  const [newCategory, setNewCategory] = useState('');
  const [errors, setErrors] = useState<ItemErrors & { newCategory?: true }>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [tab, setTab] = useState<(typeof TABS)[number]['value']>('info');
  const name = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const archiveButton = useRef<HTMLButtonElement>(null);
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

  // The sold-out mark at each location read so far. It is saved with the rest.
  const [marks, setMarks] = useState<Record<string, Mark>>(() =>
    item !== null && locations.length < 2 ? { [place ?? '']: markOf(item) } : {},
  );
  const pending = Object.entries(marks).filter(([, mark]) => markPending(mark));
  const readAt = async (dishId: string, locationId: string): Promise<MenuItem> =>
    api.call('getMenuItem', {
      path: { id: dishId },
      ...(locationId === '' ? {} : { query: { location_id: locationId } }),
    });

  /** Reads those marks again; true when someone else changed one meanwhile. */
  async function rereadMarks(dishId: string, places: readonly string[]): Promise<boolean> {
    const fresh = await Promise.all(
      places.map(async (at) => [at, await readAt(dishId, at)] as const),
    );
    setMarks((all) => {
      const next = { ...all };
      for (const [at, dish] of fresh) {
        const mark = next[at];
        if (mark !== undefined) next[at] = mergeMark(mark, dish);
      }
      return next;
    });
    return fresh.some(([at, dish]) => {
      const mark = marks[at];
      return mark !== undefined && !sameMark(mark.seen, dish);
    });
  }

  // What the fields show with nothing typed: the dish as read, with the price of the place picked.
  const untouched =
    current === null
      ? opened
      : { ...start(current, place !== null), price: centsToPesos(priced(current).price) };
  const dirty = !same(form, untouched) || pending.length > 0;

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

  // Only a new dish starts by typing: on a phone the keyboard would cover a dish opened to be read.
  useEffect(() => {
    if (item === null) name.current?.focus();
  }, [item]);

  // The button that saves is always in view and the field that stops it may not be.
  useEffect(() => {
    if (Object.keys(errors).length > 0) {
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    }
  }, [errors]);

  // One key per attempt at a create, kept while it is retried with the same data, so an answer
  // lost on the way cannot make two dishes; any edit of the form makes a new attempt.
  const keys = useRef<{ item?: string; category?: string; itemHere?: string }>({});
  const keyOf = (kind: 'item' | 'category' | 'itemHere'): string =>
    (keys.current[kind] ??= crypto.randomUUID());

  // A limited account that sees several locations is asked which one the dish is for (TM-765).
  const [choose, setChoose] = useState(false);
  const [chosen, setChosen] = useState('');
  // The picker shows the refusal as an error until a location is picked.
  const [placeMissing, setPlaceMissing] = useState(false);
  const picker = useRef<HTMLSelectElement>(null);
  // Counts the refusals: each one returns focus to the picker, also a repeat with it already shown.
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (choose) picker.current?.focus();
  }, [choose, asked]);
  const placeNeeded = () => {
    setAsked((n) => n + 1);
    setPlaceMissing(true);
    setProblem(S.menu.placeNeeded);
    setBusy(false); // with the rest: the picker takes no focus while the form is inert
  };

  /**
   * A dish for every location first. An account limited to some locations is refused (403)
   * that: with one location in sight the dish is made for it; with several the form asks which
   * (the API takes one `location_id`, not a list) and returns null. The server decides, so a
   * one-location restaurant's manager keeps making dishes for every location (TM-743, TM-765).
   */
  async function makeDish(ready: Form): Promise<{ made: MenuItem; place: string | null } | null> {
    // A copy keeps its station where that station is; with several in sight the form has none.
    const here = (locationId: string): MenuItemCreate => {
      const station = stations.find(
        (s) => s.id === source?.station_id && s.location_id === locationId,
      );
      return createBody(
        ready.stationId === undefined && station !== undefined
          ? { ...ready, stationId: station.id }
          : ready,
        locationId,
        source,
      );
    };
    const pick = locations.find((l) => l.id === chosen);
    if (choose && pick === undefined) {
      placeNeeded();
      return null;
    }
    if (pick !== undefined) {
      const made = await api.call('createMenuItem', {
        body: here(pick.id),
        idempotencyKey: keyOf('itemHere'),
      });
      return { made, place: pick.name };
    }
    try {
      const made = await api.call('createMenuItem', {
        body: createBody(ready, null, source),
        idempotencyKey: keyOf('item'),
      });
      return { made, place: null };
    } catch (error) {
      if (!isApiError(error) || error.status !== 403) throw error;
      const next = afterDishRefusal(!limited, locations);
      if (next.k === 'none') throw error;
      if (next.k === 'choose') {
        setChoose(true);
        placeNeeded();
        return null;
      }
      const made = await api.call('createMenuItem', {
        body: here(next.place.id),
        idempotencyKey: keyOf('itemHere'),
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
    if (nameTaken(form.name, current, menu)) found.nameTaken = true;
    if (Object.keys(found).length > 0) {
      setErrors(found);
      return;
    }
    setBusy(true);
    setProblem(null);
    /** The answer to the last change that went in: a save may need more than one. */
    const sent: { last: MenuItem | null } = { last: null };
    try {
      // A tablet's mark does not move the dish's version, so the server would not refuse a stale
      // one: read it again first, and write nothing when it is another.
      // shortcut: a mark made between this read and the save is still lost, until the API takes
      // the clock of the mark it replaces.
      if (
        current !== null &&
        pending.length > 0 &&
        (await rereadMarks(
          current.id,
          pending.map(([at]) => at),
        ))
      ) {
        await rereadDish(current);
        setProblem(S.menu.markChanged);
        return;
      }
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
        const result = await makeDish(ready);
        if (result === null) return;
        const { made, place: placeName } = result;
        onDone(
          placeName === null ? S.menu.created(made.name) : S.menu.createdHere(made.name, placeName),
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
      if (body === null && pending.length === 0) {
        setProblem(S.menu.nothingChanged);
        return;
      }
      // One location: everything goes in one request. Several: the price may be for one place and
      // the mark for another, and a request is for one place, so each mark goes on its own.
      const send = async (change: MenuItemUpdate) =>
        (sent.last = await api.call('updateMenuItem', {
          path: { id: current.id },
          body: change,
        }));
      const [only] = pending;
      if (locations.length < 2 && only !== undefined) {
        await send({ ...body, ...availabilityBody(current, only[1].available, place) });
      } else {
        if (body !== null) await send(body);
        for (const [at, mark] of pending) {
          await send(availabilityBody(sent.last ?? current, mark.available, at));
        }
      }
      const saved = sent.last ?? current;
      if (body !== null && 'location_id' in body && 'price' in body && priceName !== null) {
        // The row's price is the list's, not this location's: the list reloads to show its own.
        onDone(S.menu.savedPriceAt(saved.name, priceName, formatCents(body.price ?? 0)));
        return;
      }
      const marked = body === null ? pending.at(-1)?.[1] : undefined;
      onDone(
        marked === undefined
          ? S.menu.saved(saved.name)
          : marked.available
            ? S.menu.backOnSaleDone(saved.name)
            : S.menu.soldOutDone(saved.name),
        // with several locations the answer to a mark is the dish as that place sells it
        locations.length > 1 && pending.length > 0 ? undefined : saved,
      );
    } catch (error) {
      setProblem(words(error, S.menu.saveError));
      const stale = isApiError(error) && error.code === 'version_conflict';
      if (current !== null && (stale || sent.last !== null)) {
        try {
          await rereadDish(current);
          const marksMoved = await rereadMarks(current.id, Object.keys(marks));
          if (stale) {
            setProblem(
              marksMoved && pending.length > 0 ? S.menu.markChanged : S.menu.changedMeanwhile,
            );
          }
        } catch {
          // The first message stands.
        }
      }
      if (sent.last !== null) {
        setPriceTyped(false);
        onChanged();
      }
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
      onDone(S.menu.archived(current.name), { removed: current.id });
    } catch (error) {
      setConfirming(false);
      setProblem(words(error, S.menu.saveError));
    } finally {
      setBusy(false);
    }
  }

  const badName = errors.name === true || errors.nameTaken === true;
  const formId = `${id}-form`;
  const footer = confirming ? (
    <>
      <p role="alert">
        <b>{S.menu.archiveTitle(current?.name ?? '')}</b> {S.menu.archiveBody}
      </p>
      <button
        key="cancel"
        type="button"
        autoFocus
        className="btn btn-outline"
        disabled={busy}
        onClick={() => {
          setConfirming(false);
          archiveButton.current?.focus();
        }}
      >
        {S.menu.cancel}
      </button>
      <button
        type="button"
        className="btn btn-destructive"
        disabled={busy}
        aria-busy={busy}
        onClick={() => {
          void archive();
        }}
      >
        {busy && <Spinner />}
        {S.menu.archiveYes}
      </button>
    </>
  ) : (
    <>
      {problem !== null && (
        <p id={`${id}-problem`} className="notice notice-error" role="alert">
          {problem}
        </p>
      )}
      <button
        key="save"
        type="submit"
        form={formId}
        className="btn btn-primary"
        disabled={busy || priceBusy || rereading}
        aria-busy={busy}
      >
        {busy && <Spinner />}
        {current === null ? S.menu.create : S.menu.save}
      </button>
    </>
  );

  const info = (
    <form
      id={formId}
      ref={formRef}
      className="stack"
      inert={busy} // what is typed while it saves would be lost
      onSubmit={(e) => {
        void save(e);
      }}
      noValidate
    >
      <div className="field">
        <label htmlFor={`${id}-name`}>{S.menu.name}</label>
        <input
          id={`${id}-name`}
          ref={name}
          value={form.name}
          maxLength={MAX_NAME}
          autoComplete="off"
          aria-invalid={badName}
          aria-describedby={badName ? `${id}-name-error` : undefined}
          onChange={(e) => {
            set({ name: e.target.value });
          }}
        />
        {badName && (
          <span id={`${id}-name-error`} className="field-error">
            {errors.name === true ? S.menu.nameError : S.menu.nameTaken}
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
              aria-describedby={errors.price === true ? `${id}-price-error` : undefined}
              onChange={(e) => {
                setPriceTyped(true);
                set({ price: e.target.value });
              }}
            />
          </div>
          {errors.price === true && (
            <span id={`${id}-price-error`} className="field-error">
              {S.menu.priceError}
            </span>
          )}
        </div>
      </div>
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
      {choose && (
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
      {place !== null && (
        <div className="menu-form-row">
          <div className="field">
            <label htmlFor={`${id}-tax`}>{S.menu.tax}</label>
            <select
              id={`${id}-tax`}
              value={form.taxRate ?? ''}
              onChange={(e) => {
                set({ taxRate: e.target.value });
              }}
            >
              {taxChoices((current ?? source)?.tax_rate ?? null).map((c) => (
                <option key={c.value} value={c.value}>
                  {c.value === ''
                    ? S.menu.taxDefault
                    : S.menu.taxOption(c.percent ?? ratePercent(c.value))}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}-station`}>{S.menu.station}</label>
            <select
              id={`${id}-station`}
              value={form.stationId ?? ''}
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
          locations={locations}
          marks={marks}
          disabled={busy || rereading}
          onRead={async (at) => {
            const dish = await readAt(current.id, at);
            setMarks((all) => ({ ...all, [at]: markOf(dish) }));
          }}
          onChange={(at, available) => {
            setProblem(null);
            setMarks((all) => {
              const mark = all[at];
              return mark === undefined ? all : { ...all, [at]: { ...mark, available } };
            });
          }}
        />
      )}
      <DishInfoFields
        description={form.description ?? ''}
        allergens={form.allergens ?? []}
        invalid={errors.description === true}
        onChange={set}
      />
      {current !== null && (
        <div className="row">
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => {
              if (dirty) setProblem(S.menu.duplicateUnsaved);
              else onDuplicate(current);
            }}
          >
            {S.menu.duplicate}
          </button>
          <button
            type="button"
            ref={archiveButton}
            className="btn btn-ghost dish-archive"
            disabled={busy}
            onClick={() => {
              setProblem(null);
              setConfirming(true);
            }}
          >
            {S.menu.archive}
          </button>
        </div>
      )}
    </form>
  );

  return (
    <SlidePanel
      title={current?.name ?? S.menu.createTitle}
      onClose={onClose}
      dirty={dirty}
      busy={busy || rereading}
      footer={footer}
    >
      <div className="stack">
        <SlideTabs
          look="line"
          label={S.menu.panelTabs}
          options={TABS}
          value={tab}
          onChange={setTab}
        >
          {info}
        </SlideTabs>
      </div>
    </SlidePanel>
  );
}
