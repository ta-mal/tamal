# 05 - App shell: the frame every screen lives in

Date: 2026-12-01. Ticket: #139. This file says where things are in `apps/app`, which
libraries were chosen and why, and the rules for adding a module, a screen or a platform
capability. The stack itself is `04-client-stack.md`; the JS conventions are its section 7.

**What exists:** routing, a module registry gated by the contract's permissions, a frame with
four layouts, the base components the frame needs, a session with a temporary demo sign-in, a
connection bar, error boundaries and the stack proof kept as a diagnostics screen.
**What does not:** any ERP screen, and of the POS only the floor and the order exist (#164,
#165, section 5). Each other module shows a placeholder that says what will be there.

## 1. Where things are

```
apps/app/src/
  main.tsx                 starts the theme, the services and React
  strings.ts               every text a person reads (Mexican Spanish)
  app/                     App.tsx, router.tsx (the map), paths.ts, services.ts (what exists once)
  modules/                 registry.ts (every module), access.ts (who sees what), types.ts,
                           ModulePlaceholder.tsx, and one folder per module with its index.tsx
  shell/                   AppFrame, Navigation (bar and rail), AccountMenu, ConnectionBanner,
                           OutboxStatus (what waits to be sent), ScreenHeader, Panes, shell.css
  ui/                      tokens.css (PROVISIONAL), base.css, components.css, Button, Sheet,
                           Toaster, States (empty, error, loading), ErrorBoundary, Icon, theme.ts,
                           Field (text and select fields, forms.css)
  session/                 types.ts (AuthProvider, SessionUser), session.ts, appAuth.ts (the two
                           ways in), demoAuth.ts (TEMPORARY)
  pairing/                 is this device paired, to what, and its credential (#141)
  pin/                     the PIN check, the waits, the PIN session, locking by itself (#141)
  connectivity/            connectivity.ts (network and "does the API answer")
  data/                    queries.ts (TanStack Query over the API client)
  local/                   the POS database on the device (#142): index.ts and react.ts are what
                           a screen imports; the rest is its inside (06-local-data.md)
  platform/                types.ts (the interface), index.ts, shells/{capacitor,tauri,web}.ts
  screens/                 EntryScreen (what /entrar shows), pairing/ and lock/ (#141),
                           SignInScreen (TEMPORARY), StatusScreens, diagnostics/
  db/                      the door to SQLite (types.ts), one driver per shell, the migrations
  printing/                the print queue, the printers of the device, the ticket preview
                           and the jobs a person sees (#167, docs/tamal/07-printing.md)
apps/app/e2e/              browser tests (Playwright): roles, frame, resilience, accessibility
```

The map of addresses is in `app/router.tsx`: `/` (to the person's first screen), `/entrar`
(on a paired device the lock screen: who are you, and your PIN; on any other the sign-in),
`/vincular` (pairing a device and its first download), `/diagnostico` (device check: open to
anyone on a device that is not paired, behind a PIN on one that is) and one address per module
(`/venta`, `/inventario`, ...), inside the frame. A browser shows real paths; inside a shell
the route goes after `#`, because there the page is a local file with no server behind it
(`Platform.urlStyle`).

## 2. Libraries: what was chosen and why

Checked on the npm registry on 2026-12-01. Few on purpose.

| Need | Choice | Why | Not chosen |
|---|---|---|---|
| Routing | **React Router 8.5** (`react-router`, data mode) | The most used router for React, kept by a team inside Shopify; version 8 is from June 2026 and its last release from 2026-11-24. Nested routes, an error boundary per route, hash and path addresses from the same route table, `NavLink` marks the current place for screen readers. | TanStack Router 1.170: typed addresses, but no release since 2026-10-22 and an independent project. wouter: too small (no nested layouts). |
| Server data (ERP) | **TanStack Query 5.108** | The standard for "ask the API, cache, retry, refetch". One place sets the rules for every screen: retry only when the server did not answer, pause while it cannot be reached. | SWR: fewer tools for mutations. Hand-written `useEffect`: every screen would redo it. |
| App state | **None** | The session, connectivity, the sync engine and toasts are small stores read with React's own `useSyncExternalStore`. The POS keeps its state in SQLite and reads it with `useLocal`, which is TanStack Query over the local database (`06-local-data.md`). Add a state library only with a reason written here. | Zustand, Redux. |
| Fonts | **Fontsource** (Inter, Bricolage Grotesque; Latin subset, 90 kB) | The mock's two typefaces, packaged in the app: a POS cannot fetch fonts from the internet. | A CDN (needs a network). The system font (zero bytes; see section 9). |
| Browser tests | **Playwright 1.65** with **axe-core 4.14** | From Microsoft and Deque. Runs the built app in Chromium (Android, Windows, Chrome) and WebKit (iPhone, iPad, Mac). | Component tests in a simulated DOM: they cannot see layout, focus or contrast. |
| Icons | **None** | 35 line icons drawn in `ui/Icon.tsx`. | An icon package: the design system (#134) decides. |
| Modal | **None** | The browser's `<dialog>`: focus trap, Escape, inert background for free. | A dialog library. |

No UI component library: the UI kit is #134.

## 3. Modules and permissions

`modules/registry.ts` lists every module. A module has **sections**; each section names the
permissions of the contract that open it (`anyOf`). The rule, the same as
`tamal_contracts/permissions.py` states it:

- a person sees a **section** when they hold one of its permissions;
- a person sees a **module** when they see one of its sections;
- nothing else decides. The permissions come from `Me.permissions` (or `PosStaff.permissions`
  on a paired device), typed by `@tamal/api-client`: a name the contract does not have does
  not compile. The API checks every call again; this only decides what the app shows.

A module is `navigation: 'module'` (one entry in the navigation, its sections listed inside:
the ERP areas) or `'sections'` (one entry per section, because people jump between them all
day: the POS has "Mesas" and "Caja").

What each role of the contract sees today (`modules/access.test.ts` and `e2e/roles.spec.ts`
check it against the contract's role table and against the mock API):

| Role | Navigation |
|---|---|
| owner, admin | Mesas, Caja, Reportes, Inventario, Compras, Costos, Finanzas, Alertas, Menú, Personal, Dispositivos, Ajustes |
| manager | the same without Finanzas and Ajustes |
| cashier | Mesas, Caja |
| waiter | Mesas |
| kitchen | Inventario |
| support | Reportes, Inventario (without Conteos), Compras, Costos, Alertas |

Two choices inside that table (section 9 asks the founders about the first):

- **A cashier does not get "Inventario".** They hold `inventory.waste` only. Recording waste
  is an action, to be offered inside the POS; the "Merma" list needs `inventory.read`.
- **"Menú" needs `catalog.write`.** Everyone who sells holds `catalog.read`, so reading alone
  cannot open the editor. A consequence: support, who only reads, does not see "Menú".

### To add a module

1. Add its id to `ModuleId` in `modules/types.ts`.
2. Add an entry to `MODULES` in `modules/registry.ts`: address, group, icon, sections with
   their permissions, and `load: () => import('./<id>')`.
3. Add its texts to `modules` in `strings.ts` (TypeScript asks for the module; a test asks for
   every section).
4. Create `modules/<id>/index.tsx` with a default export. Its code is downloaded the first
   time the module is opened.
5. Add the role's expected navigation to the two tests named above.

### To add a screen

A module owns everything under its address. Its `index.tsx` is where its routes are:

```tsx
export default function InventoryModule() {
  return (
    <Routes>
      <Route path="conteos" element={<CountsScreen />} />      {/* a real screen */}
      <Route path="conteos/:id" element={<CountScreen />} />   {/* a screen that is not a section */}
      <Route path="*" element={<ModulePlaceholder module={moduleById('inventory')} />} />
    </Routes>
  );
}
```

A screen is built from the frame's pieces:

- `ScreenHeader` for the bar at the top (the screen's only `h1`; it also names the window).
- `Panes` for the body: give it `list`, `main` and `aside` and it shows one, two or three by
  the width of the app. What a phone cannot show beside the rest goes in a route or a `Sheet`.
- `Sheet` for anything modal: a sheet from the bottom on a phone, a dialog from a tablet up.
- `EmptyState`, `ErrorState`, `LoadingState` for the three states every list has.
- `toasts.show(...)` from `useServices()` to confirm that something happened. A toast never
  covers the navigation, a screen's title or a bar of main actions: it appears just above a
  `ToastSlot` (`ui/ToastSlot.tsx`), a line of no height. The frame has one at the bottom of
  the screen's area and every `Sheet` has one above its buttons, so most screens do nothing.
  A screen with a bar of its own at the bottom, or with a pane beside its main one, puts a
  `<ToastSlot />` where a message does no harm (above that bar, at the bottom of the main
  pane). One message at a time; while the on-screen keyboard is up it is lifted above it.
- `usePermissions()` with `canCall(permissions, 'createWaste')` to hide a button.
- ERP data: `useQuery(apiQuery(api, 'listSuppliers', { query }))`. POS data: the local
  database, never the network: read with `useLocal(q.floor())`, write with
  `usePos().addLine(...)`. The rules are in `06-local-data.md`, sections 3 and 4.

Rules a screen follows:

1. **No text in a component.** Everything a person reads is in `strings.ts`.
2. **No colour, size or font outside `ui/tokens.css`.** Stylesheets read the variables.
3. **Layout by the width of the app, never of the screen.** Use `@container app (min-width: …)`
   with the four widths (600, 960, 1280), not `@media`, and no JavaScript that measures the
   window. The same code is then right in a phone, in half of a split-screen tablet and in a
   desktop window being resized, and a rotation never jumps.
4. **48 px for anything tappable**, with `touch-action: manipulation` (the base styles do it
   for `button` and `a`). Nothing that only appears on hover.
5. **The keyboard reaches everything**, in reading order, and focus is visible. A name for
   every control (`IconButton` requires one).
6. **Motion is optional**: `prefers-reduced-motion` turns animations off globally; do not
   work around it.
7. **No shell-specific import** (`@tauri-apps/*`, `@capacitor/*`). ESLint refuses it.

### To add a platform capability

Anything that differs between a phone, a desktop and a browser goes behind `Platform`
(`platform/types.ts`): today the kind of shell, app info, preferences, secret storage,
printing and the local database. Add the method to the interface and one implementation per
shell in `platform/shells/`. Replacing Tauri with Electron means writing
`shells/electron.ts` (and a database driver) and changing two lines of `platform/index.ts`.

## 4. The frame

| Width of the app | Layout | Navigation | Panes | Modal |
|---|---|---|---|---|
| under 600 | phone | bar at the bottom: up to 4 places, or 3 and "Más", then the account | 1 | sheet from the bottom |
| 600 and up | tablet portrait | icon rail (84 px): up to 7 places, or 6 and "Más"; account at the bottom | 2 | dialog |
| 960 and up | tablet landscape | icon rail | 3 | dialog |
| 1280 and up | desktop | labelled rail (232 px) with every place, grouped | 3, wider | dialog |

A short window (a phone on its side) keeps the rail and drops its labels.

- **Safe areas.** `tokens.css` defines `--safe-top/right/bottom/left` (Capacitor's variables on
  Android, `env()` elsewhere) and `--gutter-left/right` (16 px or the safe area, whichever is
  larger). The frame pads itself; a pane uses `--pad-left`, `--pad-right` and `--pad-end`.
- **Themes.** Light and dark follow the system; the account menu can fix one (`data-theme` on
  `<html>`, set before the first paint by `public/theme-boot.js`).
- **Focus and announcements.** After a navigation focus moves to the screen (`<main>`), and a
  hidden live region reads the new window title. The first Tab stop is "Saltar al contenido".
- **Errors.** A screen that fails to render is replaced by an error state inside the frame; the
  navigation keeps working. A module whose code cannot be downloaded says so and offers to
  reload. Only a failure outside every screen reaches the full-screen crash state.
- **Content security policy.** The build writes one into the page (`vite.config.ts`): scripts
  and styles only from the app, connections only to the API. It travels in the page, so it is
  the same in every shell. #145 narrows `connect-src` to the real API address.

## 5. Session and connectivity: the seams

**`AuthProvider`** (`session/types.ts`) is how people get in: `restore()` (who the device
remembers; must work with no network), `refresh()` (ask the server again), `getToken(scheme)`
(handed to `createApiClient`, asked on every call) and `signOut()`. The shell only knows this
interface and `SessionUser` (name, role, permissions, tenant, locations, current location).

`services.auth` is `session/appAuth.ts`, which puts two ways in behind that interface:

- **A PIN on a paired device** (`pin/pinAuth.ts`, #141): built. `08-pairing-and-login.md`.
- **An account**, which is still **temporary**: `session/demoAuth.ts` with
  `screens/SignInScreen.tsx`. It sends `Bearer mock-<role>` and keeps the last answer of
  `/v1/me` so the app opens offline. It is not a login, and it is what the tests and
  `VITE_DEMO_ROLE` use.

`getToken('deviceAuth')` is the pairing's token, whoever is at the screen; `getToken('userAuth')`
is the account's, and a person who entered with a PIN has none.

- **#140 (accounts):** write an `AuthProvider` over Supabase Auth, replace `SignInScreen`, put
  both in `app/services.ts`. Tokens go in `platform.secrets`, whose current implementation is
  **not protected** (`isProtected: false`): #140 or #141 writes the Keychain, Keystore and
  desktop versions. `SessionUser.locations` and `.location` are there for the location picker.
  When `refresh()` answers null the shell signs the person out and says so; an expired session
  in the middle of a call (a `401`) is not handled yet.
- **#141 (PIN on a paired device): built.** `services.pairing` says whether this device is
  paired and holds its credential; `services.auth.pin` checks a PIN against the staff list on
  the device; `SessionUser.via === 'pin'` marks such a session, which locks by itself and is
  never restored. A paired device opens on its lock screen; any other on the account sign-in.
  See `08-pairing-and-login.md`: section 7 is what a screen author needs.
- **#142 (local database), built:** `services.local` is the POS database on the device and
  `services.sync` keeps it in step with the server, following `connectivity`. A screen reads
  with `useLocal` and writes with `usePos` (`06-local-data.md`); nothing else holds the
  database. `ConnectionBanner` says "Sincronizando…" when a sync lasts and how many changes are
  saved on the device while offline. A device that is not paired still adopts the location of
  the first demo person who signs in with a POS role (`pairing.connect`, temporary with the demo
  sign-in), so the app can be seen with data and no code.
- **#143 (outbox), built:** `services.pusher` sends what was sold on the device, in the sync
  engine's lane (`06-local-data.md`, section 11). On a device that sells, every `ScreenHeader`
  carries a small button ("Todo enviado", "3 por enviar", "Revisar envíos") that opens the list
  of what waits (`OutboxSheet`, in the frame), and `ConnectionBanner` has the outbox's line when
  there is something to say. `platform.lifecycle` says when the app leaves the front and what
  the system does with it there.
- **#164 (floor): built.** `/venta/mesas` is the floor (`modules/pos/floor/`): the tables by
  area with their state (free, open, bill asked for, partly paid), who has each, for how long
  and how much; the orders with no table; from 960 px the list of open orders beside it. It
  reads `q.floor()` and `q.staff()` and writes with `usePos().openOrder(...)`, nothing else.
  An order lives under it, at `/venta/mesas/pedido/<id>` (`modules/pos/paths.ts`), so "Mesas"
  stays marked in the navigation. Things to know:
  - "Para llevar" and "Venta rápida" are buttons of the floor screen (in its top bar from a
    tablet up, in a bar under a thumb on a phone), not of `Navigation`: the navigation still
    only holds places.
  - The floor and the order do not use `Panes`: their second pane appears at other widths
    (the open orders from 960, the ticket from 760). They follow the same rules (container
    queries on `app`, the `--pad-*` variables) in `modules/pos/floor.css`.
  - What the founders have not decided is one line each in `modules/pos/config.ts`.
  - `ui/components.css` gained `.chip`/`.chips` (a row of choices) and three pill colours;
    `ui/Icon.tsx` seven icons.
- **#165 (order screen): built.** `modules/pos/order/`: the menu by category with a search
  that forgives accents (`MenuPane`, `menu.ts`), the sheet of a dish with its option groups,
  note, seat and quantity (`ItemSheet`, `modifiers.ts`), and the ticket with what was sent and
  what was not (`Ticket`, `lines.ts`). It reads `q.order(id)`, `q.menu()`, `q.stations()`,
  `q.settings()` and writes with `addLine`, `replaceLine`, `removeLine`. Things to know:
  - A dish added puts no message on the screen: the number on its button, the bar under
    the menu and the ticket say it, and a screen reader is told in a quiet region. Its note
    and its extras are under "Editar" on its line. The other messages (a line taken off, with
    "Deshacer"; a sold-out dish) appear at the foot of the dishes, or in the ticket's sheet
    when that is where the person is.
  - Every change goes through `useOrderActions`: taps keep their order, each one sees the
    order as the one before left it, and the order a command returns is shown without waiting
    for the database to be read again.
  - The ticket sits beside the menu from 760 px; under that it is behind the bar at the
    bottom, which on a phone takes the place of the navigation's bar (an order is one task;
    the way out is the arrow at the top). The rule is in `modules/pos/order.css` and uses
    `:has()`, so it changes nothing in the frame.
  - Sending to the kitchen (#166), voids and discounts (#168, #169), the bill and payment
    (#172, #173) are not built: their buttons are where the mock has them and answer with a
    message (`POS_CHOICES.laterSteps`, and `later(...)` in `OrderScreen.tsx`). The ticket that
    builds a step replaces that call.
  - `ui/Sheet.tsx` now keeps every sheet above the on-screen keyboard: while one is open it
    reads the visual viewport and sets `--keyboard-inset` on the dialog.
  - Measured on 2026-12-01 with 80 tables (40 taken) and 300 dishes in 12 categories, in
    Chromium on one machine (Apple M4 Max), the page's main thread slowed as in
    `06-local-data.md` section 8. **Not measured on a tablet.** Nothing is virtualized: the
    dishes off the screen are skipped by the browser (`content-visibility`).

    | What, to the frame it is painted | as it is | slowed 4x | slowed 6x |
    |---|---|---|---|
    | The floor, from its address to 80 tables | 271 ms | 499 ms | 608 ms |
    | Back to the floor from an order | 14 ms | 55 ms | 83 ms |
    | Tap how many guests, to the order's menu | 42 ms | 98 ms | 216 ms |
    | Tap a dish, to the new quantity (median, p95) | 14, 27 ms | 24, 33 ms | 28, 42 ms |
    | Tap "one more" on the ticket (median, p95) | 14, 42 ms | 21, 38 ms | 27, 48 ms |
    | A search that matches all 300 dishes | 16 ms | 26 ms | 31 ms |
    | Longest frame while the 300 dishes scroll | 18 ms | 23 ms | 25 ms |
    | Keystrokes of 15 that took 16 ms or more to show | 0 | 0 | 4 (worst 24 ms) |
- **#167 (printers): built.** `/dispositivos/impresoras` is a real screen
  (`modules/devices/printers/`), behind `devices.manage`. Anything that prints calls
  `services.printing` (`printing/service.ts`), never the transport: a ticket becomes a job of
  the print queue, and `PrintAttention` in the frame says, above every screen, when one did
  not print. `platform.printer.connect()` is a conversation with a printer (write and read);
  `platform.printer.isAvailable` is false in a browser. See `07-printing.md`.

## 6. The diagnostics screen

`/diagnostico` is the proof screen of #138, restyled with the tokens and, since #142, on the
app's real local database: it takes the snapshot, shows the menu from the device, saves a test
order through the write layer and sends a ticket to a printer. "Base de datos local" shows what
the device holds and has the two checks of `06-local-data.md`, section 7. It is outside the
frame and needs no login on a device that is not paired, because on a new device it is where
the server's address is typed before anyone can sign in. It is reached from the sign-in screen,
from the pairing screen and from the account menu. On a paired device it is behind a PIN, and
the server's address is read-only there (#141). The hardware
checklist (`04-client-stack.md`, section 9) and the desktop end-to-end run in CI use it.

## 7. Tests

| Command | What |
|---|---|
| `pnpm check` | lint, format, types and unit tests (Vitest): who sees what for every role, the session, the demo sign-in, connectivity, the query rules, the bar's "Más", and the local database (migrations, snapshot and pull, the read and write layers, conflicts, the mock API, a process killed while writing). |
| `pnpm test:e2e` | the built app in Chromium and WebKit against the mock API (needs uv; once: `pnpm --filter @tamal/app exec playwright install chromium webkit`). |

The browser tests check: each role's navigation and home, on a desktop and on a phone;
addresses that are not yours; the four layouts (which navigation, how many panes, where a
sheet opens); nothing wider than the screen and nothing tappable under 48 px, at each size
and at 320 px; a rotation that lands in its final layout in one frame; safe areas (a notch and
a home indicator are simulated); keyboard paths; reduced motion; the connection bar; a module
that fails to load; the diagnostics screen; the content security policy; the local database in
the browser (the menu after a restart with no network, a price and another device's order
arriving with a pull, the page's process killed while it writes); and axe-core (WCAG 2.2 AA
and best practices) on every kind of screen at four sizes in light and dark.

The POS screens have their own (`e2e/pos/`): the floor with the demo restaurant, opening a
table (also with no network, with two fast taps, with the keyboard alone), an order pushed by
another device arriving with the next pull; taking an order (a dish with a required option in
three taps, options that change the price, note, seat and quantity, changing and taking off a
line, nine taps on "one more" made at once, search, a sold-out dish, what was sent and what
was cancelled), with totals compared to what `@tamal/money` gives for the same dishes; the
layout from 320 to 1920 px with a very long name and a very large amount, and with text twice
as large (nothing sticks out, nothing is cut, nothing is under 48 px); a sheet that stays
above a keyboard; and axe-core on every state. `pnpm --filter @tamal/app bench` also measures
both screens with 80 tables and 300 dishes (`e2e/bench/pos.bench.ts`).

One thing these tests had to learn: with "reduce motion" on, `base.css` gives every change of
style a transition of 0.01 ms, so for one frame a chip is between two states. A picture or a
contrast check taken in that frame is wrong; `painted(page)` in `e2e/pos/pos.ts` waits it out.

CI runs them in the job "App in a browser (Playwright)" and keeps the screenshots of the
shell (13 screens, four sizes, light and dark) and of the POS (`pos/`) as the artifact
`app-shell-screenshots`.

**Not covered by a machine**, to do by hand before a release: VoiceOver on an iPhone and
TalkBack on an Android tablet through sign-in, navigation and a sheet; the Android back
gesture closing a sheet; the on-screen keyboard over a form; real safe areas on a device
(checked here in the iOS simulator only).

## 8. Minimum versions

The frame needs CSS container queries: **iOS and iPadOS 16**, **Android WebView 105**, any
current desktop browser. Below that the app still works but shows the phone layout at every
size. The Xcode project still says iOS 15 (section 9).

## 9. For the founders to decide

1. **Cashier and waste.** Either the cashier's navigation stays "Mesas, Caja" and recording
   waste becomes a button inside the POS (built this way), or "Inventario" appears for
   cashiers with only "Merma" in it.
2. **Where an owner starts.** Either everyone who can sell opens in "Mesas" (built this way:
   a POS device must), or an account login on a laptop opens in "Finanzas" or "Reportes".
3. **Typefaces.** Either the mock's two fonts are packaged in the app (built this way: 90 kB,
   the mock's look), or the app uses each system's own font (zero bytes, looks native on each
   platform, loses the mock's character).
4. **Addresses in Spanish.** Either `/inventario/conteos` (built this way: people see
   addresses in a browser), or English like the code (`/inventory/counts`).
5. **Oldest iPad.** Either raise the minimum to iOS 16 (drops the iPad Air 2, iPad mini 4 and
   iPhone 7, from 2014 to 2016), or keep iOS 15 and those devices get the phone layout.

The colours are the mock's, unreviewed. All of them are in `ui/tokens.css`, which the design
system (#132, #134, #135) replaces.
