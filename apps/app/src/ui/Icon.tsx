import {
  ArrowLeftRight,
  Banknote,
  Bell,
  BookOpen,
  Camera,
  ChartColumn,
  Check,
  ChevronLeft,
  ChevronUp,
  CircleAlert,
  ClipboardList,
  Clock,
  Download,
  Ellipsis,
  FileUp,
  type LucideIcon,
  Minus,
  Package,
  PackagePlus,
  Pencil,
  Percent,
  Plus,
  Printer,
  Receipt,
  RotateCcw,
  Search,
  Send,
  ShoppingBag,
  ShoppingCart,
  SlidersHorizontal,
  Tablet,
  Trash2,
  Truck,
  Users,
  Utensils,
  Wallet,
  X,
  Zap,
} from 'lucide-react';

/**
 * The app's icons, from lucide (the design system's set, #134): only the ones named here ship.
 *
 * An icon is decoration. The words next to it carry the meaning, so every icon is hidden from
 * screen readers.
 */
const ICONS = {
  more: Ellipsis,
  tables: Utensils,
  drawer: Wallet,
  chart: ChartColumn,
  box: Package,
  cart: ShoppingCart,
  percent: Percent,
  cash: Banknote,
  bell: Bell,
  book: BookOpen,
  users: Users,
  tablet: Tablet,
  printer: Printer,
  sliders: SlidersHorizontal,
  clock: Clock,
  close: X,
  search: Search,
  plus: Plus,
  minus: Minus,
  check: Check,
  send: Send,
  trash: Trash2,
  back: ChevronLeft,
  chevronUp: ChevronUp,
  edit: Pencil,
  swap: ArrowLeftRight,
  receipt: Receipt,
  bag: ShoppingBag,
  bolt: Zap,
  camera: Camera,
  truck: Truck,
  goodsIn: PackagePlus,
  count: ClipboardList,
  download: Download,
  upload: FileUp,
  alert: CircleAlert,
  undo: RotateCcw,
} as const satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

export function Icon({ name }: { name: IconName }) {
  const Drawn = ICONS[name];
  return <Drawn className="icon" aria-hidden="true" focusable="false" />;
}
