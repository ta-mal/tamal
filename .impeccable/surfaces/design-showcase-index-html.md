---
version: 1
slug: "design-showcase-index-html"
primary_target: "design/showcase/index.html"
related_targets: []
---

# Surface brief: design showcase (Tamal visual world)

Scope: the reference page that founds Tamal's visual world, before the client app exists. Mode: Operate. It shows the ERP "Hoy" home (desktop and phone) and the POS order screen (tablet) built from the same tokens, so DESIGN.md is derived from something real.

Audience: Guillermo (builds the client), owners/managers (ERP, desktop and phone), waiters (POS tablet). Job: prove one system serves both modules. Constraints: shadcn/ui components on Tailwind v4 (tokens as CSS variables with shadcn names), Motion (motion.dev) for chart entrances and number changes, WCAG 2.2 AA plus service-floor rules (PRODUCT.md). Demo data is Taquería El Güero, synthetic.

## Direction contract

THESIS: Tamal is the kitchen's tiled wall: glazed white, cobalt, every thing in its square. It refuses the grey-sidebar SaaS dashboard with one blue accent and the dark neon POS.

OWN-WORLD: Cobalt shell (#1F3FA8) wrapping an inset glazed panel (#EEF1F6) with white cards; ink #111A33. Talavera yellow, green and orange as module and state colours; #D9481E reserved for pesos you are losing, never decorative. shadcn components, radius 10-14px, hairline border plus soft layered shadow, a faint inner highlight on primary buttons. Bricolage Grotesque (titles, figures, tight tracking), Geist (text), tabular numerals.

STORY: The owner opens the app and in one look knows how today goes, real profit, and what is costing money in pesos, then acts. The waiter taps tiles and charges without thinking.

FIRST VIEWPORT: Left cobalt rail with module nav (colour squares, alert count pill). Inset panel: greeting and date, location select and primary action top right; four KPI cards (sales, real profit, food cost, losses); dishes table with Hoy/Semana/Mes tabs at left; "Lo que te está costando" alerts column at right with peso amounts; tamalito hint below. Signature move: live figures count digit by digit with a short spring when they appear or change; charts rise staggered. POS: menu as a wall of rounded tiles, the active order lifted, the rest dimmed.

FORM: Azulejo de cocina, position 6 on the ordered list (1 rótulo de taquería, 2 Metro CDMX wayfinding, 3 cuaderno de cuadrícula, 4 plástico de fonda, 5 cartulina de mercado, 6 azulejo de cocina, 7 hoja de maíz). seed:40c98f52a3c3dfdf. Raises: flat committed cobalt shell (zoo map), reflow by whole modules (Crouwel), one reserved loss colour (orienteering), digit-by-digit figures (split-flap), active lifts while the rest dims (streaming wall), shadcn radius and Bricolage type (user steer).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Unresolved
- Dark theme for the POS at night service (scene suggests later).
- Whether AnimateNumber (Motion+) is used or a free equivalent.
