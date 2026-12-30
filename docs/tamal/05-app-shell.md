# 05 - App shell: the frame every screen lives in

Date: 2026-12-13. Ticket: #139 (epic #137). Status: **proposed**. Built on `main`'s tablet
client (pairing #141, device admin #159, settings #621, same-origin serving #618). It replaces
PR #252, which rebuilt `apps/app` on the old spike and could not be merged; this PR reuses its
module registry, its layouts, its connectivity store, its accessibility and layout tests
and the five decisions of section 9.

## 1. Where things are (`apps/app/src`)

| Path | What it is |
|---|---|
| `modules/registry.ts` | Every module in the navigation's order, its group (`pos`, `erp`, `admin`), its sections, the contract permissions that open each one, and whether it lives in "Más" (`more`: always, or only on a phone). |
| `modules/access.ts` | Pure functions: which places a list of permissions opens (`destinationsFor`; `accountDestinations` for an account), and `posOnly` for a tablet before the server answers. |
| `modules/pos`, `modules/erp`, `modules/admin` | One file per family, downloaded the first time one of its modules opens (`React.lazy`). Today each shows `ModulePlaceholder`. |
| `shell/Navigation.tsx` | The rail (tablet and up) and the bottom bar (phone), the "Más" panel and the button to the other side. |
| `shell/fit.ts` | What each side shows in the rail, in the bar and in "Más" (`sideOf`). |
| `shell/ModuleView.tsx` | The chosen place's screen, with its download error ("No se pudo cargar esta sección"). |
| `shell/useDestination.ts` | Which place is on screen, and which office page "Volver" goes back to; a place the person can no longer see falls back to the first. |
| `connectivity/` | The connectivity store: what the device says and what the last API call showed; every client from `makeApi` reports to it. |
| `styles/frame.css` | The two layouts, by container query on the shell. |
| `strings.ts` | Every word, in Mexican Spanish: `S.modules` (each module and section) and `S.shell`. |

Sign-in, the PIN session, tokens and routing are `main`'s, unchanged: `/gerente` is the
manager's side (account sign-in), every other path is the tablet (PIN).

## 2. Who sees what

What the navigation shows comes from `GET /v1/me` (`Me.permissions`) for the session in use.
A section shows when the person holds one of its permissions; a module when one of its sections
shows. The API checks every call again: the shell only hides what a person cannot use.

The navigation has two sides that never mix (#2054):

- **The office** (administration): Finanzas, Reportes, Inventario, Costos, Menú, Personal, "Más",
  and Punto de venta at the very bottom. "Más" is a panel with Alertas (and how many wait, also on
  the button), Salón y mesas, Estaciones, Dispositivos, Impresoras and Ajustes. Purchases
  and orders open over Inventario, with its buttons "Pedir" and "Agregar".
- **The point of sale**: Mesas, Caja, Mi turno, Ventas de hoy, Impresoras (paired tablets only),
  Cocina, and at the bottom the way to the office: "Volver", to the page and section they were on,
  or "Negocio" when they have not been there yet. Whoever has no office page has no such button.

| Session | Starts on | Office | Point of sale |
|---|---|---|---|
| Account: owner, admin | Finanzas | everything above | Mesas, Caja, Mi turno, Ventas de hoy, Cocina |
| Account: manager | Reportes | the same without Finanzas and Ajustes | the same |
| Account: support | Reportes | Reportes, Inventario, Costos, Alertas | none |
| PIN: manager | Mesas | Reportes, Inventario, Alertas (a PIN session holds no admin, finance, cost or purchasing permission; purchases since contract v0.32, #648) | everything, Impresoras too |
| PIN: cashier | Mesas | none | Mesas, Caja, Mi turno, Cocina |
| PIN: waiter | Mesas | none | Mesas, Mi turno, Cocina |
| PIN: kitchen | Cocina | Inventario | Cocina |

An account starts on the first page it may see, so nobody lands on one that refuses them. A PIN
starts on the first place of the POS (TM-1441).

On a tablet, until `GET /v1/me` answers for that PIN (or with no network), the navigation shows
only the POS places the staff list allows (`posOnly`): the POS works without the server, the
rest needs it.

A QR on screen (Dispositivos) stays alive while the manager looks at another place, except
Ajustes, which ends it.

## 3. The two layouts

Chosen by the width of the shell (a container query), so a split-screen tablet or a resized
window gets the right one.

| Width | Layout |
|---|---|
| under 600 px | phone: a bar at the bottom. In the office: Finanzas, Reportes, Inventario, Costos and "Más", which also holds Menú, Personal and Punto de venta. In the POS: its places, with "Más" when they do not fit, and the way back |
| 600 and up | a rail of icons with their names, 88 px wide (76 px on a paired tablet, D26) |

Where the rail is too short (a phone on its side) its places scroll, and "Más" and the button to
the other side stay in view. Turning the phone with "Más" open closes it.

Every icon has one size and one stroke. When the page changes the rail stays still, the mark
travels to the new place (0.3 s) and the page comes in 24 px with a fade (0.22 s): from below or
above beside the rail, from the side on a phone. The POS's pages do not move (#1332: a tap on a
moving screen gets lost). With `prefers-reduced-motion` everything is immediate.

Only the panel scrolls; the bar and the rail never cover it. Every navigation target is at
least 48 px each way.

## 4. To add a module or a screen

1. Add its id to `ModuleId` (`modules/types.ts`) and an entry to `MODULES`, with its group and,
   per section, the permissions that open it. Its place in the list is its place in the rail; `more`
   puts it in "Más".
2. Add its texts to `S.modules` in `strings.ts` (a test fails if a section has none).
3. Its screens go in its family's folder; the family file receives `ModuleScreenProps`.
4. Update the role table in `modules/access.test.ts`: it is the product decision, written out.

## 5. Tests

- `modules/whoSeesWhat.test.ts`: which screens each role sees, wherever they are: moving one never
  gives it or takes it away.
- `modules/access.test.ts`: each role of the contract against its navigation; the registry.
- `shell/fit.test.ts`: the two sides of each role: the rail, the phone bar and "Más".
- `connectivity/connectivity.test.ts`: the store and the client wrapper.
- `e2e/shell-helpers.ts`: `openPlace(page, name)` opens a page from anywhere; use it, never the
  rail's buttons, so the next move of a page breaks no test.
- `e2e/shell.spec.ts`: each demo person's navigation, the two sides and "Volver", lazy loading, a module that cannot load.
- `e2e/frame.spec.ts`: the two layouts, no sideways scroll, the movement, 48 px targets, keyboard, "Más".
- `e2e/accessibility.spec.ts`: axe-core (WCAG 2.2 AA) on each kind of screen at four sizes.

## 6. Not in this PR

- A native shell (#139's third "done when"): `main` has no Capacitor or Tauri shell; they come
  back under #137 (`04-client-stack.md`, "Where the proof is").
- Addresses per module (`/inventario/conteos`): `main` routes only `/gerente` and the tablet.
- Dark theme, the account menu and the diagnostics screen of PR #252.

## 7. For the founders to decide (proposed, copied from PR #252)

1. **Cashier and waste.** Either the cashier's navigation stays "Mesas, Caja" and recording
   waste becomes a button inside the POS (built this way), or "Inventario" appears for
   cashiers with only "Merma" in it.
2. **Where an owner starts.** Decided by Arturo in #2054: an account starts on the first page of the
   office it may see (Finanzas for an owner); a PIN starts in the POS.
3. **Typefaces.** Either the mock's two fonts are packaged in the app (built this way: 90 kB,
   the mock's look), or the app uses each system's own font (zero bytes, looks native on each
   platform, loses the mock's character). On `main` the packaged font is Plus Jakarta Sans,
   for figures too (#2052).
4. **Addresses in Spanish.** Either `/inventario/conteos` (built this way: people see
   addresses in a browser), or English like the code (`/inventory/counts`). Not used yet
   (section 6).
5. **Oldest iPad.** Either raise the minimum to iOS 16 (drops the iPad Air 2, iPad mini 4 and
   iPhone 7, from 2014 to 2016), or keep iOS 15 and those devices get the phone layout.

The rail's icons take the text's colour: the redesign (#2052) has no colour per module.
