---
name: Tamal
description: POS and ERP for Mexican restaurants; one tiled-wall system for the waiter's tablet and the owner's desk.
colors:
  primary: "#1F3FA8"
  primary-hover: "#2A4CC0"
  primary-foreground: "#FFFFFF"
  background: "#EEF1F6"
  foreground: "#111A33"
  card: "#FFFFFF"
  card-foreground: "#111A33"
  secondary: "#E4E9F2"
  secondary-foreground: "#111A33"
  muted: "#F6F8FB"
  muted-foreground: "#56627A"
  accent: "#E8EDFF"
  accent-foreground: "#1F3FA8"
  border: "#DCE2EC"
  input: "#CBD3E0"
  ring: "#3558D6"
  sidebar-foreground: "#D6DFFF"
  sidebar-accent: "rgba(255,255,255,.14)"
  focus-on-dark: "#FFE07A"
  loss: "#B5340E"
  loss-soft: "#FCEBE4"
  destructive: "#9F1F3A"
  success: "#17784A"
  success-soft: "#E2F4EA"
  warning: "#F2B705"
  warning-soft: "#FFF4CC"
  warning-line: "#EED98A"
  warning-foreground: "#5C4500"
  mod-ventas: "#F2B705"
  mod-inventario: "#5FD39A"
  mod-recetas: "#9DB4FF"
  mod-compras: "#C9D4FF"
  mod-gastos: "#F28B4B"
  mod-alertas: "#FFC9B8"
typography:
  display:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "38px"
    fontWeight: 700
    lineHeight: 1.05
    letterSpacing: "-0.03em"
  figure:
    fontFamily: "Geist Mono, ui-monospace, SFMono-Regular, monospace"
    fontSize: "42px"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "-0.03em"
    fontFeature: "tnum"
  headline:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "24px"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "21px"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.03em"
  figure-sm:
    fontFamily: "Geist Mono, ui-monospace, SFMono-Regular, monospace"
    fontSize: "20px"
    fontWeight: 600
    letterSpacing: "-0.03em"
    fontFeature: "tnum"
  body:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.5
  body-sm:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 500
  caption:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
rounded:
  xs: "8px"
  sm: "10px"
  md: "12px"
  lg: "14px"
  panel: "18px"
  full: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  2xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.sm}"
    padding: "0 16px"
    height: "42px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  button-outline:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.sm}"
    padding: "0 16px"
    height: "42px"
  button-outline-hover:
    backgroundColor: "{colors.muted}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.foreground}"
    rounded: "{rounded.sm}"
    height: "42px"
  button-ghost-hover:
    backgroundColor: "{colors.secondary}"
  button-destructive:
    backgroundColor: "{colors.destructive}"
    textColor: "{colors.primary-foreground}"
    rounded: "{rounded.sm}"
    height: "42px"
  button-pos:
    rounded: "{rounded.md}"
    padding: "0 22px"
    height: "56px"
  input:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "42px"
  card:
    backgroundColor: "{colors.card}"
    rounded: "{rounded.lg}"
  badge-ok:
    backgroundColor: "{colors.success-soft}"
    textColor: "{colors.success}"
    typography: "{typography.caption}"
    rounded: "{rounded.full}"
    padding: "3px 10px"
  badge-loss:
    backgroundColor: "{colors.loss-soft}"
    textColor: "{colors.loss}"
    rounded: "{rounded.full}"
    padding: "3px 10px"
  badge-warn:
    backgroundColor: "{colors.warning-soft}"
    textColor: "{colors.warning-foreground}"
    rounded: "{rounded.full}"
    padding: "3px 10px"
  badge-neutral:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.muted-foreground}"
    rounded: "{rounded.full}"
    padding: "3px 10px"
  tabs:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.muted-foreground}"
    rounded: "{rounded.sm}"
    padding: "3px"
  tab-active:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.xs}"
    height: "32px"
  nav-item:
    textColor: "{colors.sidebar-foreground}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "44px"
  nav-item-active:
    backgroundColor: "{colors.sidebar-accent}"
    textColor: "{colors.primary-foreground}"
  pos-tile:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.lg}"
    padding: "16px 14px 14px"
    height: "112px"
  pos-table:
    backgroundColor: "{colors.card}"
    rounded: "{rounded.md}"
    padding: "0 14px"
    height: "64px"
  pos-table-active:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
  tamalito:
    backgroundColor: "{colors.foreground}"
    textColor: "#E6EBF7"
    rounded: "{rounded.lg}"
    padding: "18px"
---

# Design System: Tamal

## Overview

**Creative North Star: "The Kitchen's Tiled Wall"**

Tamal is glazed white tile set in cobalt grout: every thing in its square, wipeable, legible from across the room. A flat, committed cobalt shell (the sidebar on desktop, the bottom bar on phone) wraps an inset glazed panel; white cards sit on that panel with a hairline border and a soft layered shadow. Talavera yellow, green and orange live as small coloured squares that name modules and states, the way a painted tile marks a station. One reserved colour, loss, marks pesos the restaurant is losing, and nothing else.

The same tokens serve two jobs. The ERP is dense but calm: a strip of four live figures, tables that read like Excel, alerts priced in pesos. The POS is the wall at service speed: menu items as large rounded tiles, the active table lifted in cobalt while the rest dims, the total always in view. Motion is part of the material: figures roll digit by digit, charts rise once, the POS answers a tap and gets out of the way.

Built on shadcn/ui and Tailwind v4. Tokens deliberately use shadcn CSS variable names (`--background`, `--primary`, `--card`, `--radius`, ...) so they map straight into Tailwind v4 `@theme`. Tamal-specific additions are `--loss` (+ `-soft`), `--success`, `--warning` (+ `-soft`, `-foreground`), the `--mod-*` module colours, `--shadow-*` and `--highlight`. Light theme only for now; a dark POS theme for night service is an open decision, not a rule. This world refuses the grey-sidebar SaaS dashboard with a single blue accent and the dark neon POS.

**Key Characteristics:**
- Cobalt shell, glazed inset panel, white cards: three layers, always in that order.
- Module colours as small squares (12px, 4px corners), never as fills behind text.
- One loss colour reserved for pesos being lost.
- Geist for titles and text, Geist Mono for every money figure and numeric table cell, tabular numerals everywhere numbers align.
- Rolling digits as the signature move; charts rise staggered once.
- Service-floor legibility: 16px body, 56px primary POS targets, nothing colour-only.

## Colors

A cool, glazed palette: one saturated cobalt, blue-tinted neutrals, and warm Talavera colours kept small and purposeful.

### Primary
- **Cobalt** (primary): the shell (sidebar, phone bottom bar, page edge), primary buttons, today's bar in charts, the active POS table, the switch track. Hover is **Bright Cobalt** (primary-hover). Its pale wash **Cobalt Glaze** (accent) fills the non-today chart bars.

### Secondary
- **Talavera Yellow** (warning): food-cost and "revisa" states, the tamalito's face tile, the Ventas module square. On text it is never used directly; text on yellow surfaces uses **Dark Ochre** (warning-foreground) on **Pale Yellow** (warning-soft), with **Ochre Line** (warning-line) as the border of a highlighted alert or tile family.
- **Kitchen Green** (success): "Bien" badges, positive deltas, the real-profit square, the empty-state check, on **Mint Wash** (success-soft).

### Tertiary
- **Loss Red** (loss): pesos being lost. See The Loss Is Pesos Rule. Soft surface is **Loss Wash** (loss-soft).
- **Wine** (destructive): destructive actions and form errors (void a sale, invalid input). Separate from loss on purpose.

### Module colours
- **Ventas** (mod-ventas), **Inventario** (mod-inventario), **Recetas y costos** (mod-recetas), **Compras** (mod-compras), **Gastos y nómina** (mod-gastos), **Alertas** (mod-alertas). They identify modules as 12px squares in the cobalt rail and as icon tints in the phone bottom bar. They are tuned to read on cobalt, not on white.

### Neutral
- **Glazed Panel** (background): the inset work surface inside the cobalt shell.
- **Tile White** (card): cards, the POS order column, inputs, outline buttons.
- **Ink** (foreground): all body text, titles, and the dark tamalito card.
- **Grout Grey** (secondary): tab tracks, quantity chips, ghost hover, neutral badges, sold-out tiles.
- **Wash** (muted): table headers, row hover, the POS menu area.
- **Slate** (muted-foreground): labels, dates, secondary lines; passes AA on white, glazed panel and wash.
- **Hairline** (border) for cards, dividers and table rules; **Field Edge** (input) for input strokes.
- **Focus Blue** (ring) for focus on light surfaces; **Pale Gold** (focus-on-dark) for focus on cobalt and ink, text selection, and the tamalito's bold lead.
- **Rail Text** (sidebar-foreground) for inactive nav on cobalt; **Rail Lift** (sidebar-accent) behind the active item.

### Named Rules
**The Loss Is Pesos Rule.** Loss Red marks pesos being lost and nothing else: peso amounts in alerts, the losses KPI figure and its square, a low-margin figure and its badge, the icon tile of a loss alert. Never decorative, never for errors, never for destructive actions; those are Wine. If a red element on screen does not represent money leaving, it is the wrong red.

**The AA Darkening Rule.** Loss and success were darkened from the direction's originals (#D9481E, #1F8A55) to pass WCAG AA on small text on their soft washes. Never brighten them back.

**The Squares Not Fills Rule.** Module and state colours appear as small squares, icon tiles and badge washes. They never flood a card or a section.

## Typography

**Display and Body Font:** Geist (with ui-sans-serif, system-ui)
**Figure Font:** Geist Mono (with ui-monospace, SFMono-Regular)

**Character:** One family, two voices, pinned by the owner (Arturo). Geist (shadcn's default) carries titles at 700 with tight tracking (-0.03em) and working text at 400-600. Geist Mono carries money and measurements: KPI figures, totals, alert amounts, tile prices, chart values and numeric table cells, so columns line up like a spreadsheet and the rolling digits keep a fixed width. The showcase loads both from Google Fonts; the app must self-host them.

### Hierarchy
- **Display** (700, 38px, 1.05): the page greeting ("Buenas tardes, así va tu día"). 30px on phone.
- **Figure** (Geist Mono 600, 42px, 1, -0.03em): the live KPI figures. 34px on phone; the POS total uses 38px.
- **Headline** (700, 24px): the POS order header ("Mesa 7").
- **Title** (700, 21px): card titles.
- **Figure Small** (Geist Mono 600, 19-21px): peso amounts in alerts, prices on POS tiles. Numeric table cells use Geist Mono at body-small size.
- **Body** (400, 16px, 1.5): default text, inputs, POS order lines, nav. Prose capped at 68ch.
- **Body Small** (400-600, 15px): tables, buttons, alert titles, the tamalito.
- **Label** (500, 14px): KPI labels, tabs, field labels (600), card subtitles.
- **Caption** (500-600, 13px): badges, table headers, chart values, secondary lines. Nothing smaller in product UI except the 12px nav pill and phone tab labels.

### Named Rules
**The Every Peso In Mono Rule.** Every money figure and numeric cell (KPIs, totals, alert amounts, tile prices, chart values, table numbers) is Geist Mono. Names and prose are never mono.

**The Reading Glasses Rule.** Body text is 16px, working text never below 13px, so an owner of 50 reads it without glasses.

## Layout

Desktop: a 232px cobalt rail and an inset panel (18px corners, 10px gap from the viewport edge on three sides). Inside the panel: a header row (greeting left, location select and primary action right), the four-figure today strip, then a 12-column grid with 12px gaps; content blocks span 7 + 5. Card headers pad 16px 20px; the panel pads 24px 28px.

Rhythm is a 4px base with 12px as the default gap between cards and 8-10px inside clusters (button rows, alert lists).

Responsive behaviour reflows by whole modules, never by squeezing:
- ≤1100px: 7/5 blocks stack full width; POS tiles go to 3 columns.
- ≤820px (phone): the rail becomes a fixed cobalt bottom bar (five items, 48px min height, safe-area padding); the panel goes full bleed with square corners; the today strip becomes 2×2; low-value table columns hide and their meaning collapses into an inline badge; the POS order column moves below the menu; tiles go to 2 columns.

POS tablet: menu area on Wash with a 340px order column on the right; tables scroll horizontally above category tabs and a 4-column tile grid.

## Elevation & Depth

A hybrid: tonal layering does most of the work (cobalt shell, glazed panel, white card), and shadows are soft and layered, never hard or offset. Primary surfaces carry a faint inner top highlight like light on glaze.

### Shadow Vocabulary
- **Hairline lift** (`--shadow-sm`): outline buttons, selects, inputs.
- **Card** (`--shadow-card`): every card and POS tile at rest.
- **Lift** (`--shadow-lift`): the active POS table, and only the active element.
- **Glaze highlight** (`--highlight`): primary buttons, the active nav item, today's chart bar, icon tiles, the switch track. POS tiles use a stronger white inset (0.8) for a glazed face.
- **Panel** (0 2px 6px rgba(0,0,0,.16)): the inset panel against the cobalt shell only.

### Named Rules
**The One Lifted Rule.** Only one thing lifts at a time: the active POS table rises 4px with the Lift shadow while the other tables flatten to Wash and Slate. Lift means "this is what you are working on".

## Shapes

Gently rounded tiles. Corners step with size: 8px for small chips and active tabs, 10px for buttons, inputs, nav items and icon tiles, 12px for alert rows, POS tables and large POS buttons, 14px (`--radius`) for cards and POS tiles, 18px for the inset panel, full pills for badges and counts. Module squares are 12px with 4px corners. Borders are 1px hairlines; chart bars round 8px on top and 3px at the base so they stand like tiles.

## Components

Built from shadcn/ui primitives restyled by the tokens. Icons are lucide (shadcn's set), 18px at stroke 2, 14px inside badges and sort headers.

### Buttons
- **Shape:** gently rounded (10px), 42px tall, Geist 600 15px, 8px icon gap.
- **Primary:** Cobalt with white text, glaze highlight plus a 1px shadow; hover to Bright Cobalt; press nudges down 1px.
- **Outline:** Tile White, Hairline border, hairline lift; hover to Wash.
- **Ghost:** transparent; hover to Grout Grey.
- **Destructive:** Wine with white text ("Anular venta").
- **POS large:** 56px tall, 12px corners, 17px text. Every primary POS action (Cobrar, A cocina) uses it.
- **Disabled:** 50% opacity. **Loading:** a 16px ring spinner before the label, `aria-busy`.

### Chips (badges)
- **Style:** full pill, Geist 600 13px, coloured text on its own wash: ok (green), warn (ochre on yellow), loss (loss red), neutral (slate on grout).
- **State:** every badge carries a word ("Bien", "Margen bajo", "Meta 30%"), never colour alone.

### Cards / Containers
- **Corner Style:** 14px.
- **Background:** Tile White on the glazed panel.
- **Shadow Strategy:** Card shadow at rest (see Elevation).
- **Border:** 1px Hairline.
- **Internal Padding:** header 16px 20px; content 20px.
- **Today strip:** one card holding four figures split by hairline rules, not four look-alike cards. Each figure: a coloured square + label, the rolling figure, a badge.

### Inputs / Fields
- **Style:** 42px, Tile White, Field Edge stroke, 10px corners, 16px text, cobalt caret, hairline lift. Label above (14px 600), hint below (13px Slate).
- **Focus:** border to Focus Blue with a 3px 20% Focus Blue halo.
- **Error:** border to Wine with a 3px soft Wine halo and a 13px Wine message that says what to do.

### Navigation
- **Desktop rail:** on Cobalt; 44px items, Geist 500 16px in Rail Text, each led by its module square. Hover adds an 8% white wash; active gets Rail Lift, white text and the glaze highlight. Alert counts are white pills with cobalt text. Settings sits at the foot.
- **Phone:** a fixed Cobalt bottom bar with five icon+label items (lucide icons tinted with module colours), same active treatment.
- **Tabs:** segmented, a Grout Grey track (3px padding) with the selected tab raised to Tile White. On the POS, category tabs grow to 44px.

### Rolling Figure (signature)
Every live figure (KPIs, the POS total) is a row of digit windows; each digit is a doubled 0-9 strip. Entrance: one full forward turn (0.9s, ease-out `cubic-bezier(.16,1,.3,1)`, 40ms stagger per digit), so the real value never leaves the screen. Value change: a short spring (stiffness 260, damping 26, 35ms stagger). Reduced motion: the value appears instantly. The full value lives in `aria-label`; the strips are `aria-hidden`. Driven by Motion (`motion/react` in the app).

### Chart Bars
Bars rise staggered once when scrolled into view (scaleY from the base, 0.7s, 60ms stagger) from a visible default. Today's bar is Cobalt with the glaze highlight and a cobalt value; past days are Cobalt Glaze. The chart carries a text alternative with every value.

### POS Tiles and Tables
- **Tile:** 112px minimum, 14px corners, a white glaze gradient over its face, inset highlight plus Card shadow, item name Geist 600 17px, price Geist Mono 600 21px. A category may tint its tiles (tacos use Pale Yellow with Ochre Line). Press scales to 0.97. Sold out: Grout Grey, no shadow, and a written reason ("Se acabó el aguacate").
- **Table selector:** 64px chips; the active one becomes Cobalt and lifts (see The One Lifted Rule).
- **Order column:** Tile White, lines with a 36px quantity chip, the total as a rolling figure, two large buttons always visible.

### Tamalito
The AI assistant's hint card: Ink background, light text, a 40px Talavera Yellow face tile, its name in Pale Gold, a translucent white button. It explains a number and suggests an action; it never produces the number.

## Do's and Don'ts

### Do:
- **Do** use the shadcn variable names for every token so the values drop into Tailwind v4 `@theme`; add new Tamal tokens beside them, not instead of them.
- **Do** keep the three layers: Cobalt shell, Glazed Panel, Tile White cards.
- **Do** set every money figure and numeric cell in Geist Mono, and roll live figures digit by digit.
- **Do** make every primary POS action at least 56px tall.
- **Do** pair every colour signal with a word or icon: badges carry text, sold-out tiles say why.
- **Do** keep POS motion to tap feedback (press scale, the lift of the active table, the total rolling); save entrances for the ERP.
- **Do** honour reduced motion: figures and charts land instantly.
- **Do** write UI copy in Mexican Spanish with tú ("Se te acabó el aguacate en Centro"); code and this file stay in English.
- **Do** self-host Geist and Geist Mono in the app.

### Don't:
- **Don't** use Loss Red for anything that is not pesos being lost: not decoration, not errors, not destructive buttons.
- **Don't** brighten Loss Red or Kitchen Green back to their original values; they fail AA on small text.
- **Don't** fill cards or sections with module colours; they are squares and tints on cobalt.
- **Don't** lift more than one element at a time.
- **Don't** set working text below 13px or body text below 16px.
- **Don't** build a grey-sidebar dashboard with one blue accent, or a dark neon POS.
- **Don't** use hard offset shadows; depth here is soft and layered.

## POS Flows (TM-135)

Clickable wireframe: https://claude.ai/artifact/PQgmZXjsARQcHDfh3guGGK (page "Flujo final (opción 2)"; press Play on the floor screen). The page "Propuestas" keeps the five directions that were compared and the research behind them.

**Chosen direction: tiles with shortcuts (option 2).** The order screen is the POS layout above (menu tiles on Wash, a 340px order column), with three changes:
- Each food tile has two buttons under its face: **+ Extras** and **Nota**. Tapping the face adds the dish as it comes. There are no exclusion or option buttons ("sin cebolla"): those go in the note.
- **Extras are charged separately.** Each extra is its own line under the dish, with its price (`+ Extra queso $15.00`). Picking an extra in the sheet adds the dish with that extra in one tap.
- **The note is free text** for the kitchen, shown in italics under the dish.

Screens: 1 floor (tables by area: free, occupied with time and amount, asked for the bill; takeout and quick sale), 2 order (extras, note, send to kitchen, printer offline), 3 split (by dish with one tap per dish, "Todas" to share a dish; or in equal parts, the leftover centavos go to the first parts), 4 pay (tip, several methods, change; works without internet), 5 void a sent dish (reason and manager PIN), 6 shift close (blind cash count by denomination, then expected vs counted; a shortfall is shown in Loss Red because it is pesos lost).

**Taps, counted from the floor with the table already open:**

| Action | Taps |
|---|---|
| Add a dish | 2 (table, dish) |
| Add a dish with one extra | 3 (table, + Extras, the extra) |
| Add a dish with a note | 3 plus typing the note |
| Send to kitchen | 1 |
| Pay in exact cash | 3 (Cobrar, Efectivo, Exacto) |
| Void a dish already sent | 3 plus a 4-digit PIN |

**Error paths:** no internet is a yellow status chip, never a blocking dialog, and every sale is stored and synced later (contract §5). A kitchen printer that does not answer shows a banner on the order: the ticket is kept and retried, with a "print at the cashier" option.

### Waiter devices (phone and portrait tablet)

Same canvas, page "Meseros (celular y tableta)". Waiters use the same tiles, extras and notes as the cashier, so there is one way to take an order.
- **Phone (390 wide):** 1 my tables (mine or all, free tables below, takeout and quick sale), 2 order and bill in one screen (menu with a "Ver cuenta" bar showing what is not sent yet; the bill sends to the kitchen and voids), 3 pay at the table (tip, equal parts to the centavo, card or cash with change), 4 void with manager PIN. Extras and notes open as bottom sheets.
- **Portrait tablet (800 × 1280):** the waiter's tables in the cobalt top bar, menu tiles in 3 columns, the bill as a bottom panel with the total and the two large buttons.

| Action on the phone | Taps |
|---|---|
| Add a dish | 2 (table, dish) |
| Add a dish with one extra | 3 (table, + Extras, the extra) |
| Send to kitchen | 2 (Ver cuenta, A cocina) |
| Pay by card at the table | 3 (Cobrar, Tarjeta, Confirmar) |
