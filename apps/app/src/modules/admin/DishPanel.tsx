import { type SyntheticEvent, useEffect, useId, useRef, useState } from 'react';
import {
  type ApiClient,
  type Centavos,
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
import type { InventoryAccess } from '../erp/inventory/kit';
import { NewIngredientPanel } from '../erp/inventory/NewIngredientPanel';
import { DishInfoFields } from './DishInfoFields';
import { DishSummary, RecipeTab } from './RecipeTab';
import { GroupPicker } from './GroupPicker';
import { SoldOut } from './SoldOut';
import {
  answered,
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
  noAnswer,
  normRate,
  pesosToCents,
  ratePercent,
  sameForm,
  sameMark,
  settleForm,
  settleMark,
  taxChoices,
  updateBody,
  validateItem,
} from './menuForm';
import { isSoldOut } from './soldOutView';
import { allStored, anyStored, dishStored, NOTHING, type Stored, withStored } from './stored';
import { useDishRecipe } from './useDishRecipe';

const NEW_CATEGORY = '__new__';

/** The panel's sections. */
export type DishTab = 'info' | 'recipe';
const INFO = { value: 'info', label: S.menu.tabInfo } as const;
const TABS = [INFO, { value: 'recipe', label: S.menu.tabRecipe }] as const;

interface Props {
  api: ApiClient;
  /** What the account can do with recipes and costs; null when it is not known. */
  access: InventoryAccess | null;
  /** The tab to open on. */
  first?: DishTab;
  /** The location whose price to open with, when the account sees several. */
  at?: string;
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

/** An answer to a retry that says nothing of the try before it: a session to renew, a wait. */
const notYet = (error: unknown) =>
  noAnswer(error) || (isApiError(error) && [401, 408, 429].includes(error.status));

/** What to say when someone else changed the dish, its sold-out mark, or both. */
const changedNotice = (dish: boolean, mark: boolean) =>
  !mark ? S.menu.changedMeanwhile : dish ? S.menu.bothChanged : S.menu.markChanged;

/** The dish for the list: `saved` as one location sells it, with the price and the mark that the
 * list shows. Its version is the new one, so opening it again does not start from the old one.
 * `toAll` is the price that was just saved for every location, if one was. */
const asListed = (saved: MenuItem, row: MenuItem, toAll?: Centavos | null): MenuItem => ({
  ...saved,
  price: toAll ?? row.price,
  is_available: !isSoldOut(row),
  sold_out: row.sold_out ?? null,
});

/** What the panel works from: the dish as read, what is typed, and the marks. */
interface View {
  current: MenuItem;
  form: Form;
  marks: Record<string, Mark>;
  /** The dish as the location whose price shows sells it. */
  there: MenuItem | null;
}

/** A write whose answer never came, until the server is read: it may have gone in. */
type Lost =
  | {
      k: 'create';
      body: MenuItemCreate;
      key: string;
      form: Form;
      /** The menu before it: once the list reloads, the dish it made is in it. */
      menu: readonly MenuItem[];
    }
  | {
      k: 'change';
      was: Form;
      form: Form;
      marks: Record<string, boolean>;
      /** The price that went out for every location, when it did. */
      everywhere?: number;
      /** It was archived after that, and that answer did not come either. */
      archiving?: true;
      /** It was answered with this version, and what failed came after it: only the dish is to be
       * read again. */
      known?: number | undefined;
    }
  | { k: 'archive' };

/**
 * One dish in a panel over the menu: create it, edit it, archive it or start a copy of it. Only
 * a name, a category and a price are asked for (#158): the rest of the contract's fields keep
 * their defaults, or what the dish already has.
 */
export function DishPanel({
  api,
  access,
  first = 'info',
  at = '',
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
  const [tab, setTab] = useState<DishTab>(first);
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
  const [lost, setLost] = useState<Lost | null>(null);
  const doubted = lost !== null && !(lost.k === 'change' && lost.known !== undefined);
  const record = useRef<Stored>({ ...NOTHING, prices: {} });
  /** The server has the dish as it is typed. */
  const isStored = (now: Pick<View, 'form' | 'marks'>) =>
    dishStored(record.current, now.form, now.marks, forAll());
  /** Says it after what is already stored. */
  const say = (message: string, now: Pick<View, 'form' | 'marks'> = { form, marks }) => {
    setProblem(withStored(record.current, isStored(now), message));
  };
  /** The person was told that it is not known if it was stored: the next "Cerrar" closes. */
  const warned = useRef(false);
  // The price field was typed in since the place was last picked, and that is not known to be in
  // the server. A ref: what is said right after reading the server depends on it.
  const priceTyped = useRef(false);
  /** The price typed is for every location. */
  const forAll = () => locations.length > 1 && priceAt === '' && priceTyped.current;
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
  const shown = (dish: MenuItem, there: MenuItem | null): Form => ({
    ...start(dish, place !== null),
    ...(there === null ? {} : { price: centsToPesos(there.price) }),
  });
  const untouched = current === null ? opened : shown(current, priceSeen);
  const recipe = useDishRecipe(access, current?.id ?? null, at || (locations[0]?.id ?? ''), record);
  const [making, setMaking] = useState<{ name: string; unit: 'kg' | 'L' | 'pza' } | null>(null);
  const dirty = !sameForm(form, untouched) || pending.length > 0 || recipe.dirty;
  const rate =
    form.taxRate === undefined
      ? ((priceSeen ?? current ?? source)?.tax_rate ?? null)
      : form.taxRate === ''
        ? null
        : form.taxRate;
  const price = { gross: pesosToCents(form.price), rate };

  /** The server was read, `there` for the place whose price shows: the record is of that. */
  const nowStored = (dish: MenuItem, there: MenuItem | null, inAll?: number | false) => {
    if (record.current.dish !== null)
      record.current.dish = { name: dish.name, form: shown(dish, there), marks: {}, inAll };
  };

  /** The dish's own price is one location's: only each of them says if all have this one. */
  async function inEvery(dishId: string, cents: number): Promise<boolean> {
    if (locations.length < 2) return true;
    const each = await Promise.all(
      locations.map((l) =>
        readAt(dishId, l.id).catch((error: unknown) => {
          // A dish of one location alone is not there for the others.
          if (!noAnswer(error) && isApiError(error) && error.status === 404) return null;
          throw error;
        }),
      ),
    );
    return each.every((d) => d === null || d.price === cents);
  }

  async function pickPriceLocation(next: string) {
    if (current === null) return;
    priceRun.current += 1;
    const run = priceRun.current;
    keys.current = {};
    setPriceAt(next);
    priceTyped.current = false;
    setProblem(null);
    setErrors({});
    nowStored(current, null);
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
      nowStored(current, there);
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

  // Costos shows one location's price: the panel opens with that one.
  useEffect(() => {
    if (priceChoice && at !== '') void pickPriceLocation(at);
    // only on opening
  }, []);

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
    const post = async (body: MenuItemCreate, kind: 'item' | 'itemHere') => {
      const key = keyOf(kind);
      try {
        return await api.call('createMenuItem', { body, idempotencyKey: key });
      } catch (error) {
        if (noAnswer(error)) setLost({ k: 'create', body, key, form: ready, menu });
        throw error;
      }
    };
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
      const made = await post(here(pick.id), 'itemHere');
      return { made, place: pick.name };
    }
    try {
      const made = await post(createBody(ready, null, source), 'item');
      return { made, place: null };
    } catch (error) {
      if (noAnswer(error) || !isApiError(error) || error.status !== 403) throw error;
      const next = afterDishRefusal(!limited, locations);
      if (next.k === 'none') throw error;
      if (next.k === 'choose') {
        setChoose(true);
        placeNeeded();
        return null;
      }
      const made = await post(here(next.place.id), 'itemHere');
      return { made, place: next.place.name };
    }
  }

  function set(change: Partial<Form>) {
    // The category's key is for its name: another field does not make a second category.
    delete keys.current.item;
    delete keys.current.itemHere;
    warned.current = false;
    setForm((f) => ({ ...f, ...change }));
    setErrors({});
    setProblem(null);
  }

  /** Someone else changed the dish: read it again (also as the picked location sells it) and
   * keep working from it; the form keeps what was typed and takes every field not touched. */
  async function rereadDish(read: MenuItem): Promise<'archived' | 'moved' | 'same'> {
    // The place cannot be changed while the dish is read again: the answer is merged for the
    // place that was showing.
    setRereading(true);
    try {
      const fresh = await api.call('getMenuItem', { path: { id: read.id } });
      if (fresh.is_active === false) return 'archived';
      const here =
        priceAt === ''
          ? fresh
          : await api.call('getMenuItem', {
              path: { id: read.id },
              query: { location_id: priceAt },
            });
      // The price sent, or typed, for every location may be only in the one that shows.
      const typedPrice = pesosToCents(form.price);
      const all =
        priceAt === '' &&
        typedPrice === fresh.price &&
        record.current.dish !== null &&
        (forAll() || record.current.dish.inAll !== undefined)
          ? await inEvery(read.id, typedPrice)
          : undefined;
      setCurrent(fresh);
      if (priceAt !== '') setPriceSeen(here);
      nowStored(fresh, priceAt === '' ? null : here, all === true ? fresh.price : all);
      // A price retyped as the one read is replaced by the re-read one, so it is no longer
      // "typed again" and the next save does not write the re-read price to every location.
      // A price typed that differs from the one read is kept by the merge, and stays "typed".
      if (typedPrice === priced(read).price) priceTyped.current = false;
      if (all === false) priceTyped.current = true;
      setForm((typed) => mergeFresh(priced(read), here, typed));
      // The lists it picks from may be as old as the dish was: someone may have added a category.
      onChanged();
      return all !== false &&
        sameForm(shown(read, priceSeen), shown(fresh, priceAt === '' ? null : here))
        ? 'same'
        : 'moved';
    } finally {
      setRereading(false);
    }
  }

  const adopt = (view: View) => {
    setCurrent(view.current);
    setForm(view.form);
    setMarks(view.marks);
    if (priceAt !== '') setPriceSeen(view.there);
    setLost(null);
    warned.current = false;
  };

  /** Reads what became of the change with no answer, and works from that. Throws when it cannot. */
  async function settle(view: View, change: Extract<Lost, { k: 'change' }>) {
    const places = Object.entries(view.marks);
    const { everywhere } = change;
    // One that went out before this change is looked at again: the form still says it.
    const before = priceAt === '' ? record.current.dish?.inAll : undefined;
    const claimed = everywhere ?? (typeof before === 'number' ? before : undefined);
    const [fresh, there, inAll, ...marked] = await Promise.all([
      readAt(view.current.id, ''),
      priceAt === '' ? null : readAt(view.current.id, priceAt),
      claimed === undefined ? undefined : inEvery(view.current.id, claimed),
      ...places.map(([at]) => readAt(view.current.id, at)),
    ]);
    const now = shown(fresh, there);
    const wentToAll = everywhere === undefined ? undefined : inAll;
    const dish = settleForm(change.was, change.form, now, view.form, wentToAll);
    let stored = dish.stored || (wentToAll === true && fresh.version !== view.current.version);
    /** How many of the changes since are this panel's: each request moves the version by one. */
    let ours = stored || dish.untold ? 1 : 0;
    let markMoved = false;
    const settled: Record<string, Mark> = {};
    places.forEach(([at, mark], n) => {
      const result = settleMark(mark, change.marks[at], marked[n] ?? fresh);
      settled[at] = result.mark;
      if (result.stored && (locations.length > 1 || !stored)) ours += 1;
      stored ||= result.stored;
      markMoved ||= result.others;
    });
    const typed = stored ? answered(dish.form, change.form, now) : dish.form;
    const next: View = { current: fresh, form: typed, marks: settled, there };
    if (stored || change.known !== undefined)
      record.current.dish ??= { name: fresh.name, form: now, marks: {} };
    nowStored(fresh, there, inAll === true ? claimed : inAll);
    if (fresh.is_active === false) return 'archived' as const;
    // A price that is the server's now was not typed: it does not go to every location. One that
    // went to all and is not in all of them is still to go.
    const toAll =
      pesosToCents(dish.form.price) === pesosToCents(view.form.price) &&
      (inAll === false ||
        (priceTyped.current && (change.known !== undefined ? inAll !== true : !stored)));
    priceTyped.current = toAll;
    adopt(next);
    onChanged();
    // Another location's price does not show here: the version says that somebody changed something.
    const dishMoved = dish.others || fresh.version > (change.known ?? view.current.version + ours);
    return { view: next, stored, markMoved, dishMoved, toAll };
  }

  /** The dish typed is not all in the server. */
  const dishLeft = (dish: MenuItem, there: MenuItem | null, now: Pick<View, 'form' | 'marks'>) =>
    !isStored(now) &&
    (!sameForm(now.form, shown(dish, there)) ||
      Object.values(now.marks).some(markPending) ||
      (forAll() && record.current.dish?.inAll === false));

  /** The recipe and the prices again, before they are written over, and the dish with them when
   * nothing else is going to read it. True when there is something to say first, and it is said. */
  async function rereadRecipe(dish: MenuItem | null, alone: boolean): Promise<boolean> {
    const reading = alone && dish !== null ? readAt(dish.id, '') : null;
    const [told, fresh] = await Promise.all([recipe.reread(dish?.id ?? null, reading), reading]);
    if (fresh?.is_active === false) {
      gone(fresh.name);
      return true;
    }
    if (told !== null) {
      say(told);
      setTab('recipe');
      return true;
    }
    if (dish === null || fresh === null || fresh.version === dish.version) return false;
    if ((await rereadDish(dish)) !== 'moved') return false;
    say(S.menu.changedMeanwhile);
    return true;
  }

  /** Someone else archived it. A recipe typed stays in the panel; `closing`: it is being left. */
  function gone(dishName: string, closing = false, now?: Pick<View, 'form' | 'marks'>) {
    const notice = [
      S.menu.archivedMeanwhile(dishName),
      anyStored(record.current) ? S.menu.restNotSaved : S.menu.changesNotSaved,
    ].join(' ');
    onChanged();
    if (recipe.left() && !closing) {
      say(notice, now);
      return;
    }
    const at = now ?? { form, marks };
    onDone(
      withStored(record.current, isStored(at), notice),
      current === null ? undefined : { removed: current.id },
    );
  }

  /** Closes, and says what of all that was sent is in the server. */
  function closeSaying() {
    if (!anyStored(record.current)) {
      onClose();
      return;
    }
    const same = isStored({ form, marks });
    const left =
      recipe.left() || (current !== null && dishLeft(current, priceSeen, { form, marks }));
    onDone(withStored(record.current, same, left ? S.menu.restNotSaved : ''));
  }

  /** Closing with a write in doubt: the server is asked first, so nobody leaves believing that
   * nothing changed when it did. If it cannot be asked it says so, and the next time it closes. */
  async function leave() {
    const unsure = doubted || recipe.doubt !== null;
    if (!unsure || warned.current) {
      if (unsure) onChanged();
      closeSaying();
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      if (recipe.doubt !== null && current !== null) {
        if (await rereadRecipe(current, lost === null)) {
          onChanged();
          return;
        }
      }
      const recipeLeft = recipe.left();
      if (lost === null || !doubted) {
        onChanged();
        if (
          current !== null &&
          anyStored(record.current) &&
          (recipeLeft || dishLeft(current, priceSeen, { form, marks }))
        )
          say(S.menu.saveOrClose);
        else closeSaying();
        return;
      }
      if (lost.k === 'create') {
        const { name: sentName, location_id: at } = lost.body;
        const listed = await api.listAll('listMenuItems', {
          query: { q: sentName, ...(at == null ? {} : { location_id: at }) },
        });
        const made = listed.find(
          (d) => d.name === sentName && !lost.menu.some((m) => m.id === d.id),
        );
        if (made === undefined) {
          onClose();
          return;
        }
        if (sameForm(form, lost.form) && !recipeLeft) {
          onDone(S.menu.created(made.name), made);
          return;
        }
        const cents = lost.body.price;
        const inAll = (await inEvery(made.id, cents)) && cents;
        record.current.dish = { name: made.name, form: shown(made, null), marks: {}, inAll };
        if (inAll === false) priceTyped.current = true;
        const view = viewOf(made, answered(form, lost.form, shown(made, null)));
        adopt(view);
        onChanged();
        say(S.menu.saveOrClose, view);
        return;
      }
      if (current === null) return;
      if (lost.k === 'archive') {
        const fresh = await readAt(current.id, '');
        if (fresh.is_active === false) {
          onDone(S.menu.archived(current.name), { removed: current.id });
        } else closeSaying();
        return;
      }
      const result = await settle({ current, form, marks, there: priceSeen }, lost);
      if (result === 'archived') {
        if (lost.archiving === true) onDone(S.menu.archived(current.name), { removed: current.id });
        else gone(current.name, true);
        return;
      }
      const { view } = result;
      if (!anyStored(record.current)) onClose();
      else if (recipeLeft || dishLeft(view.current, view.there, view))
        say(S.menu.saveOrClose, view);
      else
        onDone(
          allStored(record.current, S.menu.saved(view.current.name), recipe.used()),
          view.current,
        );
    } catch {
      warned.current = true;
      say(recipe.doubt === null ? S.menu.unread : S.menu.recipe.unread(recipe.doubt));
    } finally {
      setBusy(false);
    }
  }

  const viewOf = (dish: MenuItem, typed: Form): View => ({
    current: dish,
    form: typed,
    marks: locations.length < 2 ? { [place ?? '']: markOf(dish) } : {},
    there: null,
  });

  async function save(e: SyntheticEvent) {
    e.preventDefault();
    const found: ItemErrors & { newCategory?: true } = validateItem(
      creatingCategory ? { ...form, categoryId: 'x' } : form,
    );
    if (creatingCategory && newCategory.trim() === '') found.newCategory = true;
    if (nameTaken(form.name, current, lost?.k === 'create' ? lost.menu : menu))
      found.nameTaken = true;
    if (Object.keys(found).length > 0) {
      setTab('info');
      setErrors(found);
      return;
    }
    if (!recipe.check()) {
      setTab('recipe');
      return;
    }
    if (recipe.refused !== null) {
      say(recipe.refused);
      setTab('recipe');
      return;
    }
    setBusy(true);
    setProblem(null);
    /** The answer to the last change that went in: a save may need more than one. */
    const sent: { last: MenuItem | null } = { last: null };
    /** The change being written, for when its answer does not come. */
    let trying: Lost | null = null;
    let unsettled = doubted;
    /** Only reading so far: nothing new can be in doubt. */
    let reading = false;
    let view: View | null = current === null ? null : { current, form, marks, there: priceSeen };
    let toAll = priceTyped.current;
    /** The dish is stored: its recipe goes after it. If that fails the panel stays, with what was
     * typed, and `keep` leaves it working on the dish that is there. `keep` null: the dish had
     * nothing to save. */
    const finish = async (
      dish: MenuItem,
      notice: string,
      listed: MenuItem,
      sentForm: Form,
      keep: (() => void) | null,
    ) => {
      const sentMarks = Object.fromEntries(
        Object.entries(view?.marks ?? {}).map(([at, mark]) => [at, mark.available]),
      );
      if (keep !== null)
        record.current.dish = {
          name: dish.name,
          form: sentForm,
          marks: sentMarks,
          inAll:
            view === null
              ? dish.price
              : trying?.k === 'change' && trying.everywhere !== undefined
                ? trying.everywhere
                : record.current.dish?.inAll,
        };
      const failed = recipe.left() ? await recipe.write(dish.id) : null;
      if (failed === null) {
        onDone(allStored(record.current, notice, recipe.used()), listed);
        return;
      }
      keep?.();
      warned.current = false;
      say(failed, { form: sentForm, marks: view?.marks ?? {} });
      setTab('recipe');
      onChanged();
    };
    /** A dish just made: from here on it is changed, never made again. */
    const keepMade = (made: MenuItem) => () => {
      adopt(viewOf(made, shown(made, null)));
    };
    try {
      // Nothing is written over a recipe or a price that someone else changed meanwhile, nor with
      // a cost that is not the one on the screen: the price of the dish is put looking at it.
      const repriced =
        recipe.cost.k !== 'none' &&
        (form.price !== untouched.price || form.taxRate !== untouched.taxRate);
      if (recipe.pending || recipe.doubt !== null || recipe.cleared || repriced) {
        try {
          const alone =
            lost === null && current !== null && !dishLeft(current, priceSeen, { form, marks });
          if (await rereadRecipe(current, alone)) return;
        } catch {
          if (doubted || recipe.doubt !== null) onChanged();
          say(
            doubted
              ? S.menu.unread
              : recipe.doubt !== null
                ? S.menu.recipe.unread(recipe.doubt)
                : anyStored(record.current)
                  ? S.menu.restNotRead
                  : S.menu.recipe.notRead,
          );
          return;
        }
      }
      if (lost?.k === 'create') {
        // The same request with the same key answers with the dish it made, or makes it now.
        let made: MenuItem;
        try {
          made = await api.call('createMenuItem', { body: lost.body, idempotencyKey: lost.key });
        } catch (error) {
          if (!notYet(error)) {
            unsettled = false;
            setLost(null);
          }
          throw error;
        }
        unsettled = false;
        record.current.dish = {
          name: made.name,
          form: shown(made, null),
          marks: {},
          inAll: made.price,
        };
        if (sameForm(form, lost.form)) {
          const only = locations.find((l) => l.id === lost.body.location_id)?.name;
          await finish(
            made,
            only === undefined ? S.menu.created(made.name) : S.menu.createdHere(made.name, only),
            made,
            shown(made, null),
            keepMade(made),
          );
          return;
        }
        // Something was typed since: that dish exists, so it is changed, never made twice.
        view = viewOf(made, answered(form, lost.form, shown(made, null)));
        adopt(view);
        onChanged();
      } else if (lost?.k === 'archive' && view !== null) {
        const fresh = await readAt(view.current.id, '');
        unsettled = false;
        setLost(null);
        warned.current = false;
        if (fresh.is_active === false) {
          onDone(S.menu.archived(view.current.name), { removed: view.current.id });
          return;
        }
        // It did not reach the server: with nothing else to save, that is what there is to say.
        if (!dirty) {
          say(S.menu.notArchived);
          return;
        }
      } else if (lost?.k === 'change' && view !== null) {
        reading = !doubted;
        const result = await settle(view, lost);
        reading = false;
        unsettled = false;
        if (result === 'archived') {
          if (lost.archiving === true)
            onDone(S.menu.archived(view.current.name), { removed: view.current.id });
          else gone(view.current.name);
          return;
        }
        ({ view, toAll } = result);
        if (result.dishMoved || result.markMoved) {
          say(changedNotice(result.dishMoved, result.markMoved), view);
          return;
        }
      }
      const waiting = Object.entries(view?.marks ?? {}).filter(([, mark]) => markPending(mark));
      // A tablet's mark does not move the dish's version, so the server would not refuse a stale
      // one: read it again first, and write nothing when it is another.
      // shortcut: a mark made between this read and the save is still lost, until the API takes
      // the clock of the mark it replaces.
      if ((lost === null || lost.k === 'archive') && current !== null && waiting.length > 0) {
        try {
          const places = waiting.map(([at]) => at);
          if (await rereadMarks(current.id, places)) {
            const read = await rereadDish(current);
            if (read === 'archived') gone(current.name);
            else say(changedNotice(read === 'moved', true));
            return;
          }
        } catch (error) {
          // Nothing went out yet.
          say(noAnswer(error) ? S.menu.notReread : words(error, S.menu.notReread));
          return;
        }
      }
      let { categoryId } = view?.form ?? form;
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
      const ready = { ...(view?.form ?? form), categoryId };
      if (view === null) {
        const result = await makeDish(ready);
        if (result === null) return;
        const { made, place: placeName } = result;
        await finish(
          made,
          placeName === null ? S.menu.created(made.name) : S.menu.createdHere(made.name, placeName),
          made,
          shown(made, null),
          keepMade(made),
        );
        return;
      }
      const { current: dish, there } = view;
      const body = updateBody(
        there === null ? dish : { ...dish, price: there.price },
        ready,
        place,
        priceChoice && priceAt !== '' ? priceAt : null,
        priceChoice && priceAt === '' && toAll,
      );
      if (body === null && waiting.length === 0) {
        if (recipe.left()) {
          await finish(dish, S.menu.saved(dish.name), dish, ready, null);
          return;
        }
        if (lost?.k === 'change' && lost.archiving === true) {
          say(S.menu.notArchived);
          return;
        }
        // What was sent before had gone in, whole.
        if (anyStored(record.current))
          onDone(allStored(record.current, S.menu.saved(dish.name), recipe.used()), dish);
        else setProblem(S.menu.nothingChanged);
        return;
      }
      trying = {
        k: 'change',
        was: shown(dish, there),
        form: ready,
        marks: Object.fromEntries(waiting.map(([at, mark]) => [at, mark.available])),
        ...(priceChoice && priceAt === '' && typeof body?.price === 'number'
          ? { everywhere: body.price }
          : {}),
      };
      // One location: everything goes in one request. Several: the price may be for one place and
      // the mark for another, and a request is for one place, so each mark goes on its own.
      const send = async (change: MenuItemUpdate) =>
        (sent.last = await api.call('updateMenuItem', {
          path: { id: dish.id },
          body: change,
        }));
      const [only] = waiting;
      if (locations.length < 2 && only !== undefined) {
        await send({ ...body, ...availabilityBody(dish, only[1].available, place) });
      } else {
        if (body !== null) await send(body);
        for (const [at, mark] of waiting) {
          await send(availabilityBody(sent.last ?? dish, mark.available, at));
        }
      }
      const saved = sent.last ?? dish;
      const went = answered(ready, ready, shown(saved, there));
      const change = { ...trying, form: went };
      const keepChange = () => {
        // the next save, or closing, reads the dish as it is now
        setForm(went);
        setLost({ ...change, known: saved.version });
        priceTyped.current = false;
      };
      if (body !== null && 'location_id' in body && 'price' in body && priceName !== null) {
        // The row's price is the list's, not this location's: the list reloads to show its own.
        await finish(
          saved,
          S.menu.savedPriceAt(saved.name, priceName, formatCents(body.price ?? 0)),
          asListed(saved, dish),
          went,
          keepChange,
        );
        return;
      }
      const marked = body === null ? waiting.at(-1)?.[1] : undefined;
      await finish(
        saved,
        marked === undefined
          ? S.menu.saved(saved.name)
          : marked.available
            ? S.menu.backOnSaleDone(saved.name)
            : S.menu.soldOutDone(saved.name),
        // with several locations the answer to a mark is the dish as that place sells it
        locations.length > 1 && waiting.length > 0
          ? asListed(saved, dish, body !== null && !('location_id' in body) ? body.price : null)
          : saved,
        went,
        keepChange,
      );
    } catch (error) {
      if (reading && noAnswer(error)) say(S.menu.restNotRead, view ?? undefined);
      else
        say(
          unsettled && noAnswer(error) ? S.menu.unread : words(error, S.menu.noAnswer),
          view ?? undefined,
        );
      if (unsettled) {
        onChanged();
      } else if (trying !== null && (noAnswer(error) || sent.last !== null)) {
        // Some of it may be stored: the next save, or closing, reads the dish before anything.
        setLost(trying);
        warned.current = false;
        if (sent.last !== null) priceTyped.current = false;
        onChanged();
      } else if (view !== null && isApiError(error) && error.code === 'version_conflict') {
        try {
          const read = await rereadDish(view.current);
          if (read === 'archived') {
            gone(view.current.name);
            return;
          }
          const marksMoved = await rereadMarks(view.current.id, Object.keys(view.marks));
          say(changedNotice(read === 'moved', marksMoved && pending.length > 0));
        } catch {
          // The first message stands.
        }
      } else if (noAnswer(error)) onChanged();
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
      setProblem(words(error, S.menu.noAnswer));
      if (noAnswer(error)) {
        warned.current = false;
        setLost((before) =>
          before?.k === 'change'
            ? { ...before, archiving: true, known: undefined }
            : { k: 'archive' },
        );
        onChanged();
      }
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
      <DishSummary recipe={recipe} price={price} />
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
      hidden={tab !== 'info'} // still there: the button that saves is this form's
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
            disabled={busy || rereading || lost !== null}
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
                priceTyped.current = true;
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
            disabled={lost !== null} // the retry goes to the place it was sent to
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
              if (dirty || lost !== null || recipe.doubt !== null)
                setProblem(S.menu.duplicateUnsaved);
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
    <>
      <SlidePanel
        title={current?.name ?? S.menu.createTitle}
        onClose={() => {
          void leave();
        }}
        dirty={dirty}
        busy={busy || rereading}
        footer={footer}
      >
        <div className="stack">
          <SlideTabs
            look="line"
            label={S.menu.panelTabs}
            options={recipe.sees ? TABS : [INFO]}
            value={tab}
            onChange={setTab}
          >
            {info}
            {recipe.sees && (
              <div inert={busy} hidden={tab !== 'recipe'}>
                <RecipeTab
                  recipe={recipe}
                  price={price}
                  shown={tab === 'recipe'}
                  onCreate={setMaking}
                />
              </div>
            )}
          </SlideTabs>
        </div>
      </SlidePanel>
      {making !== null && access !== null && (
        <NewIngredientPanel
          access={access}
          place={priceAt || at || (locations[0]?.id ?? '')}
          all={recipe.live?.ingredients ?? []}
          start={making}
          onMade={recipe.add}
          onSaved={recipe.refresh}
          onClose={() => {
            setMaking(null);
          }}
        />
      )}
    </>
  );
}
