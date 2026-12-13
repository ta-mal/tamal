# 05 - App shell: the frame every screen lives in

Date: 2026-12-13. Ticket: #139 (epic #137). Status: **proposed**. Built on `main`'s tablet
client (pairing #141, device admin #159, settings #621, same-origin serving #618). It replaces
PR #252, which rebuilt `apps/app` on the old spike and could not be merged; this PR reuses its
module registry, its four layouts, its connectivity store, its accessibility and layout tests
and the five decisions of section 9.

## 1. Where things are (`apps/app/src`)

| Path | What it is |
|---|---|
| `modules/registry.ts` | Every module, its group (`pos`, `erp`, `admin`), its sections and the contract permissions that open each one. |
| `modules/access.ts` | Pure functions: which places a list of permissions opens (`destinationsFor`), and `posOnly` for a tablet before the server answers. |
| `modules/pos`, `modules/erp`, `modules/admin` | One file per family, downloaded the first time one of its modules opens (`React.lazy`). Today each shows `ModulePlaceholder`. |
| `shell/Navigation.tsx` | The rail (tablet and up) and the bottom bar with "Más" (phone). |
| `shell/ModuleView.tsx` | The chosen place's screen, with its download error ("No se pudo cargar esta sección"). |
| `shell/useDestination.ts` | Which place is on screen; a place the person can no longer see falls back to the first. |
| `connectivity/` | The connectivity store: what the device says and what the last API call showed; every client from `makeApi` reports to it. |
| `styles/frame.css` | The four layouts, by container query on the shell. |
| `strings.ts` | Every word, in Mexican Spanish: `S.modules` (each module and section) and `S.shell`. |

Sign-in, the PIN session, tokens and routing are `main`'s, unchanged: `/gerente` is the
manager's side (account sign-in), every other path is the tablet (PIN).

## 2. Who sees what

What the navigation shows comes from `GET /v1/me` (`Me.permissions`) for the session in use.
A section shows when the person holds one of its permissions; a module when one of its sections
shows. The API checks every call again: the shell only hides what a person cannot use.

| Session | Navigation |
|---|---|
| Account: owner, admin | Mesas, Caja, Reportes, Inventario, Compras, Costos, Finanzas, Alertas, Menú, Personal, Dispositivos, Ajustes |
| Account: manager | the same without Finanzas and Ajustes |
| PIN: manager | Mesas, Caja, Reportes, Inventario, Alertas (a PIN session holds no admin, finance, cost or purchasing permission; purchases since contract v0.32, #648) |
| PIN: cashier | Mesas, Caja |
| PIN: waiter | Mesas |
| PIN: kitchen | Inventario |

On a tablet, until `GET /v1/me` answers for that PIN (or with no network), the navigation shows
only the POS places the staff list allows (`posOnly`): the POS works without the server, the
rest needs it. A person with no POS place (the kitchen) reads "Tus secciones aparecen cuando la
tablet se conecte con Tamal." until then.

The manager's side opens on Dispositivos (pairing a tablet, what it is for). Dispositivos and
Ajustes open `main`'s existing screens, and "Menú" opens the floor (Salón y mesas) and the
stations (Estaciones, #159); every other place shows what it will have. An account
that may not pair tablets (no `devices.manage`) gets its own places instead of main's old "Tu
cuenta no puede vincular tablets" notice. A QR on screen stays alive while the manager looks at
another place, except Ajustes, which ends it as before.

## 3. The four layouts

Chosen by the width of the shell (a container query), so a split-screen tablet or a resized
window gets the right one.

| Width | Layout |
|---|---|
| under 600 px | phone: a bar at the bottom with five slots; past five places, the fifth is "Más", a sheet with the rest |
| 600 to 959 | tablet portrait: a rail of icons with short names; a module's sections beside its content |
| 960 to 1279 | tablet landscape: a rail with names and module squares, in groups (Punto de venta, Negocio, Administración) |
| 1280 and up | desktop: the same rail at DESIGN.md's 232 px |

Only the panel scrolls; the bar and the rail never cover it. Every navigation target is at
least 48 px each way.

DESIGN.md puts the phone bar at 820 px and under. This shell gives a portrait tablet (820 px)
an icon rail instead, as PR #252 did; the design system (#132, #134) may move the line.

## 4. To add a module or a screen

1. Add its id to `ModuleId` (`modules/types.ts`) and an entry to `MODULES`, with its group and,
   per section, the permissions that open it.
2. Add its texts to `S.modules` in `strings.ts` (a test fails if a section has none).
3. Its screens go in its family's folder; the family file receives `ModuleScreenProps`.
4. Update the role table in `modules/access.test.ts`: it is the product decision, written out.

## 5. Tests

- `modules/access.test.ts`: each role of the contract against its navigation; the registry.
- `shell/fit.test.ts`: the phone bar and "Más".
- `connectivity/connectivity.test.ts`: the store and the client wrapper.
- `e2e/shell.spec.ts`: each demo person's navigation, lazy loading, a module that cannot load.
- `e2e/frame.spec.ts`: the four layouts, no sideways scroll, 48 px targets, keyboard, "Más".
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
2. **Where an owner starts.** Either everyone who can sell opens in "Mesas" (built this way:
   a POS device must), or an account login on a laptop opens in "Finanzas" or "Reportes".
   On `main` the manager's side opens on "Dispositivos" (section 2).
3. **Typefaces.** Either the mock's two fonts are packaged in the app (built this way: 90 kB,
   the mock's look), or the app uses each system's own font (zero bytes, looks native on each
   platform, loses the mock's character). On `main` the packaged fonts are Geist and Geist Mono.
4. **Addresses in Spanish.** Either `/inventario/conteos` (built this way: people see
   addresses in a browser), or English like the code (`/inventory/counts`). Not used yet
   (section 6).
5. **Oldest iPad.** Either raise the minimum to iOS 16 (drops the iPad Air 2, iPad mini 4 and
   iPhone 7, from 2014 to 2016), or keep iOS 15 and those devices get the phone layout.

The module colours are DESIGN.md's (`--mod-*` in `styles/tokens.css`); the design system
(#132, #134, #135) replaces the provisional parts.
