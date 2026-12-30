---
name: Tamal
description: POS and ERP for Mexican restaurants; one look for the waiter's tablet and the owner's desk, with a dark green rail, white sheets and one maize accent.
colors:
  primary: '#047857'
  primary-hover: '#065F46'
  primary-foreground: '#FFFFFF'
  selected: '#064E3B'
  selected-foreground: '#FFFFFF'
  background: '#F3F6F3'
  foreground: '#0B1F17'
  card: '#FFFFFF'
  secondary: '#E4EBE5'
  muted: '#F3F6F3'
  muted-foreground: '#55625B'
  accent: '#E1F1E8'
  accent-foreground: '#064E3B'
  border: '#DCE4DE'
  input: '#7C857F'
  ring: '#047857'
  sidebar: '#064E3B'
  sidebar-foreground: '#CFEFE0'
  sidebar-muted: '#D4F1E2'
  sidebar-hover: '#0A5C47'
  sidebar-accent: '#0E6B53'
  focus-on-dark: '#FFD24A'
  maize: '#FFD24A'
  maize-foreground: '#4A3800'
  warning: '#FFD24A'
  warning-soft: '#FFF3CC'
  warning-line: '#FFD24A'
  warning-foreground: '#4A3800'
  success: '#047857'
  success-soft: '#E1F1E8'
  loss: '#B5340E'
  loss-soft: '#FCEBE4'
  destructive: '#9F1F3A'
  sales: '#2F6BDE'
  sales-foreground: '#2458BD'
  profit: '#047857'
  profit-on-green: '#7FDCB0'
  split-supplies: '#F2A35E'
  split-payroll: '#A792EA'
  split-expenses: '#6CC0D6'
  split-fees: '#EC93BB'
  bar-track: '#F3F5F3'
  profit-soft: '#7FCBA4'
  tickets: '#7452C8'
  average: '#0C7787'
  palette-naranja: '#F7BF8A'
  palette-lila: '#C6B8F3'
  palette-celeste: '#9FD8E6'
  palette-rosa: '#F3B6D0'
  palette-amarillo: '#FBE09A'
  palette-azul: '#B5CCF5'
  palette-lima: '#DDE7A0'
  palette-arena: '#E3D3B8'
  palette-durazno: '#F7CBB8'
  palette-gris: '#D3D9D5'
  level-ok: '#BCE3CF'
  level-low: '#FFDE7D'
  level-out: '#F5C0B7'
  hero: '#064E3B'
  edge: '#BFCCC3'
  edge-primary: '#02452F'
  edge-destructive: '#5F0F22'
typography:
  display:
    fontFamily: 'Plus Jakarta Sans, ui-sans-serif, system-ui, sans-serif'
    fontSize: '38px'
    fontWeight: 700
    lineHeight: 1.05
    letterSpacing: '-0.03em'
  figure:
    fontFamily: 'Plus Jakarta Sans, ui-sans-serif, system-ui, sans-serif'
    fontSize: '42px'
    fontWeight: 700
    lineHeight: 1
    letterSpacing: '-0.03em'
    fontFeature: 'tnum'
  headline:
    fontFamily: 'Plus Jakarta Sans, ui-sans-serif, system-ui, sans-serif'
    fontSize: '24px'
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: '-0.03em'
  title:
    fontFamily: 'Plus Jakarta Sans, ui-sans-serif, system-ui, sans-serif'
    fontSize: '21px'
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: '-0.03em'
  figure-sm:
    fontFamily: 'Plus Jakarta Sans, ui-sans-serif, system-ui, sans-serif'
    fontSize: '20px'
    fontWeight: 600
    letterSpacing: '-0.03em'
    fontFeature: 'tnum'
  body:
    fontFamily: 'Plus Jakarta Sans, ui-sans-serif, system-ui, sans-serif'
    fontSize: '16px'
    fontWeight: 400
    lineHeight: 1.5
  body-sm:
    fontFamily: 'Plus Jakarta Sans, ui-sans-serif, system-ui, sans-serif'
    fontSize: '15px'
    fontWeight: 400
    lineHeight: 1.45
  button:
    fontFamily: 'Plus Jakarta Sans, ui-sans-serif, system-ui, sans-serif'
    fontSize: '15px'
    fontWeight: 700
  label:
    fontFamily: 'Plus Jakarta Sans, ui-sans-serif, system-ui, sans-serif'
    fontSize: '14px'
    fontWeight: 500
  caption:
    fontFamily: 'Plus Jakarta Sans, ui-sans-serif, system-ui, sans-serif'
    fontSize: '13px'
    fontWeight: 500
rounded:
  xs: '8px'
  sm: '14px'
  md: '14px'
  lg: '20px'
  panel: '24px'
  full: '999px'
spacing:
  xs: '4px'
  sm: '8px'
  md: '12px'
  lg: '16px'
  xl: '20px'
  2xl: '24px'
components:
  button-primary:
    backgroundColor: '{colors.primary}'
    textColor: '{colors.primary-foreground}'
    typography: '{typography.button}'
    rounded: '{rounded.full}'
    padding: '0 20px'
    height: '44px'
  button-primary-hover:
    backgroundColor: '{colors.primary-hover}'
  button-outline:
    backgroundColor: '{colors.card}'
    textColor: '{colors.foreground}'
    rounded: '{rounded.full}'
    padding: '0 20px'
    height: '44px'
  button-outline-hover:
    backgroundColor: '{colors.muted}'
  button-ghost:
    backgroundColor: 'transparent'
    textColor: '{colors.foreground}'
    rounded: '{rounded.full}'
    height: '44px'
  button-ghost-hover:
    backgroundColor: '{colors.secondary}'
  button-destructive:
    backgroundColor: '{colors.destructive}'
    textColor: '{colors.primary-foreground}'
    rounded: '{rounded.full}'
    height: '44px'
  button-pos:
    rounded: '{rounded.full}'
    padding: '0 24px'
    height: '56px'
  input:
    backgroundColor: '{colors.card}'
    textColor: '{colors.foreground}'
    typography: '{typography.body}'
    rounded: '{rounded.sm}'
    padding: '0 12px'
    height: '44px'
  card:
    backgroundColor: '{colors.card}'
    rounded: '{rounded.lg}'
  hero-card:
    backgroundColor: '{colors.hero}'
    textColor: '{colors.primary-foreground}'
    rounded: '{rounded.lg}'
  badge-ok:
    backgroundColor: '{colors.success-soft}'
    textColor: '{colors.success}'
    typography: '{typography.caption}'
    rounded: '{rounded.full}'
    padding: '3px 10px'
  badge-loss:
    backgroundColor: '{colors.loss-soft}'
    textColor: '{colors.loss}'
    rounded: '{rounded.full}'
    padding: '3px 10px'
  badge-warn:
    backgroundColor: '{colors.warning-soft}'
    textColor: '{colors.warning-foreground}'
    rounded: '{rounded.full}'
    padding: '3px 10px'
  badge-neutral:
    backgroundColor: '{colors.secondary}'
    textColor: '{colors.muted-foreground}'
    rounded: '{rounded.full}'
    padding: '3px 10px'
  tabs:
    backgroundColor: '{colors.secondary}'
    textColor: '{colors.muted-foreground}'
    rounded: '{rounded.sm}'
    padding: '3px'
  tab-active:
    backgroundColor: '{colors.card}'
    textColor: '{colors.foreground}'
    rounded: '{rounded.xs}'
    height: '32px'
  nav-item:
    textColor: '{colors.sidebar-foreground}'
    rounded: '{rounded.sm}'
    height: '62px'
  nav-item-active:
    backgroundColor: '{colors.sidebar-accent}'
    textColor: '{colors.primary-foreground}'
  pos-tile:
    backgroundColor: '{colors.card}'
    textColor: '{colors.foreground}'
    rounded: '{rounded.lg}'
    padding: '16px 14px 14px'
    height: '112px'
  pos-table:
    backgroundColor: '{colors.card}'
    rounded: '{rounded.md}'
    padding: '0 14px'
    height: '64px'
  chip-selected:
    backgroundColor: '{colors.selected}'
    textColor: '{colors.selected-foreground}'
  tamalito:
    backgroundColor: '{colors.foreground}'
    textColor: '#E3F4EA'
    rounded: '{rounded.lg}'
    padding: '18px'
---

# Design System: Tamal

## Overview

Direction changed 2026-12-29 (Arturo, #2052): the redesign ("el rediseño"). It replaces the Forest Glaze look of 2026-12-19. The approved mockup is `design/rediseno/d3.html`: open it in a browser, no build (`#finanzas`, `#inventario`, `#mesas`, ...). It has invented data; copy the look and the behaviour, not its code. The values live in `apps/app/src/styles/tokens.css`.

**Creative North Star: "Rail, sheets, one grain of maize"**

A flat dark green rail holds the places. Beside it, white sheets lie on a pale green-grey table. One accent, maize, marks what asks for attention. Buttons have an edge under them, like a physical key, and sink when pressed. There are no gradients, no glass and no colour per module.

The same tokens serve the ERP and the POS. The ERP shows short labels and figures; the POS is the same material at service speed: large solid tiles, the total always in view.

Tokens use shadcn CSS variable names (`--background`, `--primary`, `--card`, `--radius`, ...). Tamal's own sit beside them: `--selected`, `--sidebar*`, `--maize`, `--loss`, `--success`, `--warning`, `--sales`, `--profit`, `--profit-soft`, `--tickets`, `--average`, `--palette-*`, `--split-*`, `--level-*`, `--bar-track` and `--edge*`. Light theme only.

**Key Characteristics:**

- Three flat layers: green rail, pale table, white sheets.
- One accent (maize). Colour otherwise means something: sales blue, profit green, a level, a loss.
- Buttons with a 4px edge that flattens when pressed.
- One typeface, Plus Jakarta Sans, with digits of one width in every figure.
- Clean screens: a short label and a figure. No suggestions, explanations or sentences that read the data for the person; the assistant does that.
- Service-floor legibility: 16px body, 56px primary POS targets, nothing colour-only.

## Colors

### Surfaces and text

- **Table** (background, muted #F3F6F3): the page, table headers, row hover.
- **Sheet** (card #FFFFFF): cards, tiles, fields, outline buttons.
- **Hollow** (secondary #E4EBE5): tab tracks, quantity chips, neutral badges, what is free or off.
- **Ink** (foreground #0B1F17) for text; **Slate** (muted-foreground #55625B) for labels and secondary lines.
- **Line** (border #DCE4DE) for dividers; **Field line** (input #7C857F) for the border of a field, 3:1 on white.

### Green

- **Primary** (#047857): the main button, links, focus on light surfaces. Hover is #065F46.
- **Selected** (#064E3B): the rail and the option chosen in a row of chips, filters or methods. A chosen option is never the primary green: that one is for actions.
- **Rail** (sidebar #064E3B): text #CFEFE0, hover #0A5C47, the active place #0E6B53 with white text. Icons take the text's colour.

### Maize

- **Maize** (#FFD24A with text #4A3800): what waits for someone ("Pidió la cuenta", a count), warnings, and the focus ring on the rail. Its wash is warning-soft (#FFF3CC). Never white text on maize.

### Meaning

- **Sales** (#2F6BDE; as text #2458BD) and **Profit** (#047857), in charts on a white sheet. Finanzas draws both as lines over time; a loss goes under a visible zero line in Loss Red, with its minus sign.
- **Bills** (#7452C8) and **Average ticket** (#0C7787): their lines in Reportes, each in its own chart.
- **Soft profit** (#7FCBA4): profit as a wide part of a bar on a white sheet, with ink words on it (Costos).
- **Palette**, the ten pastels a restaurant chooses from for its own concepts (`--palette-*`, keys of `PaletteColor`). Fills only, with ink words on them.
- **Levels**, the fill of a stock bar on `--bar-track`: enough #BCE3CF, low #FFDE7D, below the minimum #F5C0B7. The words say it too.
- **Kinds of cost**: supplies, payroll, expenses and fees each take the Palette colour the restaurant chose (`chart_colors`), in the ring of Finanzas and its list. Fills only, never text.
- **Categories of expense:** each has its own colour of the Palette (`ExpenseCategory.color`), the same in its part of the bar and in its chip. The words beside the bar and in the chip name them.
- **Success** (#047857 on #E1F1E8): "Bien" badges, positive changes.
- **Loss Red** (#B5340E): pesos being lost. **Wine** (destructive #9F1F3A): destructive actions and form errors.

### Named Rules

**The Loss Is Pesos Rule.** Loss Red marks pesos being lost and nothing else: never decoration, errors or destructive actions; those are Wine.

**The One Accent Rule.** Maize is the only accent. A screen with maize in more than one kind of place has too much.

**The Flat Rule.** No gradients and no glass: every surface is one solid colour.

**The AA Rule.** `tokens.test.ts` holds the pairs of text and surface that must pass 4.5:1, and the lines and marks that must pass 3:1. Add a pair when you add a token.

## Typography

**Font:** Plus Jakarta Sans (self-hosted), for text and figures. `--font-mono` keeps its name for the figures and is the same letter: with it (or class `mono`) use `font-variant-numeric: tabular-nums`, so columns line up and a live figure does not jump.

### Hierarchy

- **Display** (700, 38px, 1.05, -0.03em): the page greeting. 30px on phone.
- **Figure** (700, 42px and up, 1, -0.03em): the figure that leads a page. 34px on phone; the POS total uses 38px.
- **Headline** (700, 24px): the title of a page, the POS order header ("Mesa 7").
- **Title** (700, 21px): sheet titles.
- **Figure Small** (600, 19-21px): amounts in lists, prices on POS tiles.
- **Body** (400, 16px, 1.5): text, fields, order lines. Prose capped at 68ch.
- **Body Small** (400-600, 15px): tables. **Button** (700, 15px; 17px on POS large). **Label** (500-600, 14px).
- **Caption** (500-600, 13px): badges, table headers. Nothing smaller except the 12px names under the rail's icons and in the phone's bar.

**The Reading Glasses Rule.** Body text is 16px, working text never below 13px, so an owner of 50 reads it without glasses.

## Layout

The rail and the top bar are green and flush with the screen's edges; the page is flush beside them, with 28px of padding (16px on phone). Cards pad 24px, with 12px between them and 8-10px inside clusters. Leave room under a button for its 4px edge. `docs/tamal/05-app-shell.md` has the two layouts.

Responsive behaviour reflows by whole modules, never by squeezing. Nothing scrolls sideways at 360px except a strip inside itself.

POS tablet: the menu with a 340px order column on the right; tables above, a 4-column tile grid.

## Elevation & Depth

Sheets lie flat: no shadow (`--shadow-sm` and `--shadow-card` are transparent). A sheet on the table needs no line; a card inside another sheet gets a 1px Line. Only what floats over the page (a dialog, a tip, the person typing a PIN) has `--shadow-lift`.

**The Edge.** Main, outline and destructive buttons and the PIN keys stand on a solid 4px edge of a darker tone (`--edge-size`, `--edge`, `--edge-primary`, `--edge-destructive`). Pressing moves the button down 3px and leaves 1px of edge. Ghost buttons and those on the rail have none. In the rows of the ticket, too tight for it, the edge is 1px. Nothing else in the app has an edge unless it can be pressed.

## Shapes

8px for small chips and active tabs, 14px (`--radius-sm`, `--radius-md`) for fields, rail items and tiles inside a sheet, 20px (`--radius`) for sheets and POS tiles, 24px (`--radius-panel`) for panels that slide over the page. Buttons, badges and filter chips are pills. Lines are 1px.

## Components

Icons are lucide, 18-22px, one stroke width.

### Buttons

- **Shape:** pill, 44px tall plus its edge, 700 15px, 8px icon gap.
- **Primary:** Primary green, white text, edge #02452F. **Outline:** white, edge #BFCCC3. **Destructive:** Wine, edge #5F0F22. **Ghost:** transparent, no edge.
- **Pressed:** sinks onto its edge. **Focus:** the 3px ring of the app; it goes over the edge, so a strip that scrolls does not cut it. **Disabled:** 50% opacity, does not sink. **Loading:** a 16px ring spinner before the label, `aria-busy`.
- **POS large:** 56px tall, 17px text. Every primary POS action (Cobrar, A cocina) uses it.

### Chips and badges

- **Badge:** pill, 13px, coloured text on its own wash: ok, warn, loss, neutral. Always with a word, never colour alone.
- **Filter chip:** 44px pill, white with a Line; the chosen one is Selected with white text.

### Sheets (`.card`)

White, 20px corners, 24px padding, no shadow. `.card-glass` (the name is from the earlier look) is the outer sheet of a screen: the same without its line.

**Hero card:** the figure labelled "Utilidad de operación", or "Pérdida de operación" below zero, in white on the flat hero green; muted text #D7F5E6.

### Fields

- **Style:** white, 1px Field line, 14px corners, 16px text. Label above (14px 600), hint below (13px Slate).
- **Typing:** the field's own border turns green and 2px thick. No halo and no second box around it.
- **Error:** the border turns Wine, 2px (4px while you type in it), with a 13px Wine message that says what to do.

### Panels (`ui/SlidePanel`)

What is quick to do opens over the page, never on another page. White, 540px wide and as tall as the screen, from the right; on a phone from below, 92% of the height. The title and "Cerrar" stay on top, the button that saves stays at the bottom. Saving closes it and the page is where it was. With something typed, closing asks "¿Salir sin guardar?" in its foot. A table's QR code, shown once, is asked about in its own words, and saving the table does not close it.

### Tabs and choices (`ui/SlideTabs`)

- **Line:** the sections of a page: 48px, 600 15px, a 3px primary line under the chosen one. The title and the tabs stay; the view slides to the side of the chosen tab.
- **Pill:** a filter or a choice in a form, with the look of the filter chip.
- The mark travels from one option to the other.

### Bars (`ui/GrowBar`)

A solid fill on `--bar-track`, 14px tall with 6px corners (26px and 8px when it is split in parts, 10px when it goes under a name in a phone's row). Its colour is a level, a kind of cost, sales or profit. An optional 2px Ink line marks a value, such as a minimum. The words beside it say the figures; on a pastel split bar with room (Costos) they go on it, one at each end.

### Dates (`ui/DateRow`)

One line above the figures: a shortcut ("Esta semana"), its two dates in sight, and "Comparar" when the page has it. Pressed, "contra" unfolds in a second line (0.4s, at once with reduced motion) and the button says "Quitar". What else belongs to the page (location, main button) goes at its right end. Dates that cannot be asked for leave the figures alone and say why under them. On a phone each pair of dates has its own line.

### Navigation

- **Rail:** 88px (76px on a POS tablet), a lucide icon with its name under it, every icon the same size and stroke; the active place is #0E6B53 with white text, and that mark travels to the next one (0.3s). Counts are pale maize pills. Punto de venta sits at the very bottom, under a line.
- **Phone:** the same green in a fixed bottom bar with five places.
- **"Más":** a `SlidePanel` with one row per page: icon, name, count.

### A total and its categories (`ui/CategoryBar`, `ui/CategoryChip`, `ui/MovingRows`)

- **Bar:** the total large, and beside it one bar that is that total, split by category, with each name, amount and percent under it. Under one percent is "<1%", and its part is still seen. A category picked in a filter leaves the others in the bar, faded. When each row of the list is a part (the weeks of Nómina), the row carries the colour and the percent and there is no legend; those colours go by turns and belong to no concept.
- **Chip:** the category's name in ink on its colour, 13px, under what the row is about.
- **Rows:** when a filter changes, what goes fades and the rest moves up, 250ms. The figures change at once.
- **Filters above it:** in one row and without labels over them: each says what it is of ("Todos los tipos"), and a screen reader hears its name.

### Choosing a colour (`ui/ColorPicker`)

- The ten of the Palette as 44px circles, each with its name under it. The chosen one has a check in the circle and a dark line around it, never colour alone.

### Logo

The tamal standing, in three quarters and looking right, with a coral bow, on its green square: `apps/app/src/ui/logo.svg` (the app and the favicon). The install icons in `apps/app/public` are drawn from it. See `design/brand/logo-guidelines-v1.md`.

### POS Tiles and Tables

- **Tile:** solid white, 112px minimum, 20px corners, name 600 17px, price 600 21px. Press scales to 0.97. Sold out: no fill, and a written reason ("Se acabó el aguacate").
- **Table:** free is a dashed Line with no fill; open is white with a green band; asked for the bill is pale maize with a maize line. The words say the state too.
- **Order column:** white, lines with a 36px quantity chip, two large buttons always visible.

### Tamalito

The AI assistant's hint card: Ink background, light text, a 40px maize face tile, its name in maize. It explains a number and suggests an action; it never produces the number.

### Motion

Short and only where it says something. Everything stops with `prefers-reduced-motion`. No animation library: CSS and the browser's own animations, with `--ease-slide` for what travels.

- **Panel:** in 0.34s, out 0.28s. **Tab:** 0.46s. **Bar:** 0.7s, 0.03s after the one before; from zero when it appears, from the old value when it changes, never again because a panel opened. **Page:** when the place changes in the office, 24px and a fade in 0.22s, while the rail's mark travels in 0.3s. A `CategoryBar` that has grown answers a filter in 0.25s, with its rows.

## Do's and Don'ts

### Do:

- **Do** take every colour, radius and edge from `tokens.css`.
- **Do** make every primary POS action at least 56px tall and every touch target at least 48px on the POS.
- **Do** pair every colour signal with a word or icon.
- **Do** write UI copy in Mexican Spanish with tú; code and this file stay in English.

### Don't:

- **Don't** use Loss Red for anything that is not pesos being lost.
- **Don't** add gradients, glass, a colour per module or a second accent.
- **Don't** put a halo around a field, or an edge under something that is not a button.
- **Don't** set working text below 13px or body text below 16px.
- **Don't** explain the data on the screen; that is the assistant's job.

## POS Flows (TM-135)

Clickable wireframe: https://claude.ai/artifact/PQgmZXjsARQcHDfh3guGGK (page "Flujo final (opción 2)"; press Play on the floor screen). The page "Propuestas" keeps the five directions that were compared and the research behind them.

**Chosen direction: tiles with shortcuts (option 2).** The order screen is the POS layout above (menu tiles on the Table colour, a 340px order column), with three changes:

- Each food tile has two buttons under its face: **+ Extras** and **Nota**. Tapping the face adds the dish as it comes. There are no exclusion or option buttons ("sin cebolla"): those go in the note.
- **Extras are charged separately.** Each extra is its own line under the dish, with its price (`+ Extra queso $15.00`). Picking an extra in the sheet adds the dish with that extra in one tap.
- **The note is free text** for the kitchen, shown in italics under the dish.

Screens: 1 floor (tables by area: free, occupied with time and amount, asked for the bill; takeout and quick sale), 2 order (extras, note, send to kitchen, printer offline), 3 split (by dish with one tap per dish, "Todas" to share a dish; or in equal parts, the leftover centavos go to the first parts), 4 pay (tip, several methods, change; works without internet), 5 void a sent dish (reason and manager PIN), 6 shift close (blind cash count by denomination, then expected vs counted; a shortfall is shown in Loss Red because it is pesos lost).

**Taps, counted from the floor with the table already open:**

| Action                    | Taps                           |
| ------------------------- | ------------------------------ |
| Add a dish                | 2 (table, dish)                |
| Add a dish with one extra | 3 (table, + Extras, the extra) |
| Add a dish with a note    | 3 plus typing the note         |
| Send to kitchen           | 1                              |
| Pay in exact cash         | 3 (Cobrar, Efectivo, Exacto)   |
| Void a dish already sent  | 3 plus a 4-digit PIN           |

**Error paths:** no internet is a yellow status chip, never a blocking dialog, and every sale is stored and synced later (contract §5). A kitchen printer that does not answer shows a banner on the order: the ticket is kept and retried, with a "print at the cashier" option.

### Waiter devices (phone and portrait tablet)

Same canvas, page "Meseros (celular y tableta)". Waiters use the same tiles, extras and notes as the cashier, so there is one way to take an order.

- **Phone (390 wide):** 1 my tables (mine or all, free tables below, takeout and quick sale), 2 order and bill in one screen (menu with a "Ver cuenta" bar showing what is not sent yet; the bill sends to the kitchen and voids), 3 pay at the table (tip, equal parts to the centavo, card or cash with change), 4 void with manager PIN. Extras and notes open as bottom sheets.
- **Portrait tablet (800 × 1280):** the waiter's tables in the forest-green top bar, menu tiles in 3 columns, the bill as a bottom panel with the total and the two large buttons.

| Action on the phone       | Taps                           |
| ------------------------- | ------------------------------ |
| Add a dish                | 2 (table, dish)                |
| Add a dish with one extra | 3 (table, + Extras, the extra) |
| Send to kitchen           | 2 (Ver cuenta, A cocina)       |
| Pay by card at the table  | 3 (Cobrar, Tarjeta, Confirmar) |
