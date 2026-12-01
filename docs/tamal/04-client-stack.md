# 04 - Client stack: the decision and the proof

Date: 2026-12-01. Ticket: #138. Status: **the spike keeps the proposed stack, with one condition**
(section 1). Not final: the hardware checks of section 9 are still to do, and both founders sign
it off with the other architecture decisions.

This file answers T3 of `01-architecture.md`: which technology the app is built with. It has the
decision, what was proven and how, the options that lost and why, how people will install the
app, the rules the JS code follows, the risks, and a checklist of what still needs real hardware.

## 1. The decision

**One React + TypeScript web app (Vite), wrapped with Capacitor for iOS and Android and with
Tauri for macOS and Windows, and also served as a web app.** This is the stack T3 proposed.

The spike changed two things inside it:

1. **Printing is our own native code**, not a community plugin: about 100 lines each of Swift,
   Java and Rust over the socket API of each operating system. It is the one native call the
   POS cannot lose to an abandoned plugin.
2. **The local database is one interface with three thin drivers**: native SQLite on iOS and
   Android, SQLite inside the Rust shell on desktop (our own two commands, because the official
   Tauri SQL plugin has no transactions), and the SQLite project's WebAssembly build in the
   browser. The SQL, the schema and the code above the interface are the same everywhere.

**The condition.** Nothing was run on a physical tablet or printer (section 9). The stack stands
if check H2 passes: on a mid-range Android tablet the menu must scroll and answer taps without
visible delay. That is the main place where this stack is weaker than Flutter or React Native,
and no public benchmark settles it. If H2 fails, stop and reopen this decision before #139 grows.

The two strongest reasons for the choice:

- **The team and the ERP.** Two people who write TypeScript and Python. Half the product is
  tables, forms and charts that an owner opens in a laptop browser, where web technology is the
  native one. Flutter's weakest target is the browser; React Native's weakest is the desktop.
- **Printing and offline need very little native code, and that code is ours.** This was the
  open risk of the proposal. It now runs end to end on Windows, macOS and the iOS simulator, and
  offline storage runs in the browser; Android builds and its socket code is unit-tested, but
  the app has not run on Android yet (section 2).

The runner-up is **Flutter**. It wins the two criteria the founders added on 2026-12-01 (how
native it feels, and one big company behind every target). It loses on the browser, on the ERP
half and on the team's skills. Section 3 shows the trade so the founders can overrule it.

## 2. What was proven, and how

The proof is one screen of `apps/app` (since #139 its diagnostics screen, `/diagnostico`). It
downloads `GET /v1/me` and the POS snapshot from the mock API, stores them in SQLite, shows the
menu from the database, saves a test order on the device, and sends a kitchen ticket to a
printer on TCP port 9100.

| Target | Builds | Fetch, store in SQLite, show again with the API off | Send ticket bytes to TCP 9100 |
|---|---|---|---|
| Web | local and CI | local, in Chromium: reload with the API blocked shows the stored menu and order (SQLite WebAssembly on OPFS) | not possible in a browser (section 4.1); the app says so |
| iOS | local (Xcode 26.3, simulator) and CI | local, iPad simulator: API stopped, app relaunched, data still there (native SQLite file) | local: the app in the simulator printed to a fake printer on the Mac and the bytes arrived intact; plus 4 XCTest cases in a simulator, local and CI |
| Android | CI (debug APK, 9.8 MB) | **not run** (no emulator, no device): H2 | JVM unit tests of the plugin's socket code against a local listener, in CI. **Not run inside the app**: H2 |
| macOS | CI (`Tamal.app`, 4.4 MB packed) | CI, macOS 26 runner: the built app ran against the mock API, then again with the API stopped | CI: the same run printed to a fake printer, online and offline; plus Rust tests |
| Windows | CI (NSIS installer, 3.4 MB) | CI, Windows Server 2025 runner: same end-to-end run as macOS | CI: same; plus Rust tests |

"Local" means the Mac this spike ran on. A simulator and a hosted runner are not a restaurant:
no physical phone, tablet, printer or cash drawer was used. Section 9 lists what that leaves.

How the end-to-end runs work: a "self-test" build (`VITE_SELFTEST_PRINTER=host:port`) saves three
dishes and prints them by itself on start. `apps/app/scripts/desktop-smoke.mjs` plays the server
and the printer: it starts the mock API and a TCP listener, runs the app, waits for the ticket,
opens the app's SQLite file and compares it with the API, stops the API, runs the app again and
waits for a second ticket with the same dishes.

Also proven by unit tests (38 in Vitest, 8 in Rust, 4 in Swift, 4 in Java):

- The ESC/POS encoder (`packages/escpos`): Spanish in code page PC850 (`ñ Ñ á É ¿ ¡ ü`, checked
  against Python's `cp850` codec), bold, sizes, alignment, wrapping for 58 mm and 80 mm paper,
  partial cut, drawer kick on pin 2 or 5.
- A snapshot is saved in one transaction: a failure halfway leaves the old menu whole. This was
  tested on the real SQLite engine of each side (Node's for the TypeScript, bundled for Rust).
- A `STRICT` table refuses a price that is not an integer number of centavos.

CI runs for this branch: `CI` (Python, JS, database) and `App builds` (desktop, Android, iOS),
both on pull request #245. They also run on a pull request whose base is not `main`.

## 3. The options and how they score

Grades: **strong**, **fine**, **weak**. The last three rows are the founders' criteria.

| Criterion | React + Capacitor + Tauri (chosen) | React + Capacitor + Electron | Flutter | React Native (Expo) |
|---|---|---|---|---|
| Network printing on iOS, Android, macOS, Windows | strong: proven here, our code | strong: Node sockets on desktop | strong: sockets are in Dart's standard library | fine: needs a socket module; no desktop story |
| Bluetooth and USB printing | fine: we write it per platform (4.1) | fine: good Node libraries on desktop | fine: many small packages, mixed upkeep | fine on phones, weak on desktop |
| Cash drawer | strong: bytes through the printer | same | same | same |
| SQLite, same code on every target and the web | fine: one interface, three drivers | fine: same | strong: one package runs everywhere | weak: nothing covers Windows |
| One codebase for POS and ERP | strong | strong | fine: ERP in a browser is the weak spot | weak: desktop is a second app |
| Stores and updates | strong | strong | strong | fine: mobile only |
| Fit for two people with web, TypeScript, Python | strong | strong: no Rust at all | weak: new language and UI toolkit | fine: React, but a different UI layer |
| Feels native on a phone and a mid-range Android tablet | fine, **unproven** (4.5) | same on mobile | strong | strong |
| Who stands behind each layer | fine (section 5) | fine: Electron is better backed than Tauri | strong for the framework, fine for plugins | strong on mobile, weak on desktop |
| Renders right on phone, tablet and desktop from one codebase | strong: CSS was built for this | strong | strong | fine |

What was checked for each alternative (all on 2026-12-01):

- **Flutter** (Google). Stable 3.50.1 was released 2026-11-20; the 2026 roadmap finishes the move
  to the Impeller renderer on Android and makes WebAssembly the default for the web [F1][F2].
  One framework and one renderer for all five targets, and `dart:io` opens sockets with no
  plugin. Against it: Dart and Flutter's widget system are new to both founders; in a browser a
  Flutter app paints its own canvas instead of using the page (text selection, find-in-page,
  browser zoom and accessibility are weaker), which hurts the ERP; and its critical packages are
  also one-maintainer projects (`sqlite3` and `drift` by one author, `flutter_secure_storage` by
  another, `flutter_blue_plus` by a third) [F3].
- **React Native with Expo** (Meta, Expo). Expo SDK 58 (October 2026) "does not yet support
  macOS" because `react-native-macos` is five versions behind (0.83 against 0.88), and it says
  nothing about Windows [R1][R2]. So desktop would be the web build inside a shell anyway, and
  the UI would have to be written in React Native primitives and render three ways (iOS views,
  Android views, the DOM). Shopify, the best-known React Native point of sale, announced in
  September 2026 that it is moving its apps back to Swift and Kotlin. Its stated reason is not
  speed ("React Native apps can be fast. Ours are.") but that coding agents made two native
  codebases affordable and native "keeps us closer to platform capabilities" [R3].
- **Capacitor + Electron.** `@capacitor-community/electron` had its last release in September
  2023, for Capacitor 5: dead [E1]. Electron itself (OpenJS Foundation, version 45, the base of
  VS Code and Slack) is healthy and is the **fallback for Tauri**: same web app, a shell of about
  200 lines, all TypeScript. It costs a 100 MB-class installer and more memory on the old PCs
  restaurants own. Switch if Rust becomes a drag or the system webviews misbehave.
- **Tauri on phones too.** Tauri 2 can target iOS and Android, but its own team said mobile is
  not yet a first-class target [T1]. Capacitor has shipped phone apps since 2019.

## 4. Evidence per criterion

### 4.1 Printing

Network printers listen on TCP port 9100 and print whatever bytes arrive. So printing is two
parts: making the bytes (`packages/escpos`, pure TypeScript, the same on every target) and
opening a socket (native, different on every target).

| | Network (TCP 9100) | Bluetooth | USB |
|---|---|---|---|
| iOS, iPadOS | **Proven** (simulator). Apple's Network.framework. A real device asks the user once for local network access; the text is in `Info.plist`. | Classic Bluetooth only works with MFi-certified printers, and the app must be approved for each maker's printers (Epson, Star, Zebra each run a process) [P1][P2]. Bluetooth LE printers need no certification. The same for every framework. Not built. | Apps cannot talk to arbitrary USB devices on an iPad. Not planned. |
| Android | **Tested** (JVM, CI); in the app: H2. `java.net.Socket`. | Classic Bluetooth serial works with any printer, no certification. A few dozen lines in our plugin. Not built. | USB host API. Not built. |
| macOS | **Proven** (CI, end to end). Rust `std::net`. | A paired printer appears as a serial port. Not built. | Through the system print queue in raw mode, or USB serial. Not built. |
| Windows | **Proven** (CI, end to end). Rust `std::net`. | A paired printer appears as a COM port. Not built. | The installed printer driver takes a raw job through the Windows spooler. Not built. |
| Browser | **Impossible**: a web page cannot open a raw socket. Later options are Chromium-only (WebUSB, Web Serial) or vendor-specific (printers with their own HTTP printing). | | |

Recommendation: **the MVP prints on network printers only** (Ethernet or Wi-Fi), from the four
installed apps. USB on Windows and Android comes next, because a USB receipt printer on the
cashier's PC is the most common setup; Bluetooth after that. Every one of these is code we add
to `packages/capacitor-printer` and `src-tauri/native`, behind the same `sendToPrinter` call.

What a raw socket cannot tell: whether paper came out. A printer with no paper still accepts
the job. Since #167 the app therefore holds a conversation on the connection instead of only
writing: it asks the printer for its state (`DLE EOT`), sends the job and waits for the printer
to confirm it (`07-printing.md`, section 4). The proof on this page is of the bytes going out;
the way back is tested against fake printers and must be tried on real ones (H6, H10).

Text: printers do not speak UTF-8. The encoder selects code page PC850 with `ESC t 2` and sends
one byte per character. The number that selects a code page differs between brands, so it is a
field of the printer profile, not a constant (H4, H5).

**Cash drawer:** the drawer is wired to the printer and opens when the printer receives
`ESC p 0 25 250`. The bytes are tested; a real drawer is H7.

### 4.2 Local database

`apps/app/src/db/types.ts` is the whole contract: `query(sql, params)` and `batch(statements)`,
where a batch is one transaction. Above it, plain SQL with `?` placeholders. Since #142 the
only code above it is the local store (`06-local-data.md`): the schema, what a screen reads and
writes, and how each driver keeps a write are described there.

| Target | Driver | Where the data lives |
|---|---|---|
| iOS, Android | `@capacitor-community/sqlite` 8.1.1 (bundles SQLCipher, so encryption is available later) | a file in the app's own data folder |
| macOS, Windows | `src-tauri/native/src/db.rs`: `rusqlite` with SQLite compiled in, WAL mode | a file in the app's data folder |
| Browser | `@sqlite.org/sqlite-wasm` 3.54 in a worker, "opfs-sahpool" storage | the browser's private file system for the site |
| Unit tests | Node's built-in `node:sqlite` | memory |

Why not the WebAssembly build everywhere, which would be literally one driver: on a phone the
webview's storage belongs to the browser engine, and WebKit may delete it "when exceeding the
overall quota, when the system is under storage pressure" or after inactivity, with a smaller
quota for apps than for browsers [D1]. Unsynced sales cannot live there. A native file in the
app's folder is the platform's own answer.

Why not the official Tauri SQL plugin: it has no transactions (issue open since January 2024)
[D2]. Half-saved orders are not acceptable, and we already need Rust for printing.

Browser limits, to design around in #142: one tab at a time owns the database (a second tab
falls back to memory and the app shows a warning), and the browser can still evict the data. The
web POS is a fallback for taking orders, not the place to keep a day of unsynced sales.

### 4.3 One codebase for POS and ERP

One Vite project. The drivers are loaded on demand, so each platform only downloads its own;
the same mechanism will load the `pos`, `erp` and `admin` modules lazily (#139). The production
JavaScript of the proof is 79 kB gzipped, plus 412 kB of SQLite in the browser build only.

### 4.4 Team fit

Everything a screen needs is TypeScript and CSS. The native code written in this spike is about
130 lines of Swift, 95 of Java and 220 of Rust (with the SQLite commands, without the tests). Rust
and the Android SDK are not needed on a developer's machine: CI builds and tests those targets.
An iOS build needs a Mac with Xcode 26.

### 4.5 How it feels (founders' criterion a)

Honest state: **not measured on real hardware**, and the public comparisons found are blog posts
without method [X1]. What is known:

- The UI runs in the system webview: WKWebView on Apple devices, Android System WebView
  (Chromium), WebView2 (Chromium) on Windows. Scrolling is done by the browser's compositor, off
  the JavaScript thread, so a long list scrolls smoothly unless the page fights it.
- A POS screen is buttons, lists and a keypad. It is the easy case for a webview; games, maps
  and heavy gestures are the hard one. Web-based POS products run in restaurants today: Odoo's
  point of sale is a browser app that works offline on tablets [X2].
- The costs are real: a cold start loads the webview and then the bundle (expect it to be
  slower than a native app by a fraction of a second on a cheap tablet); the keyboard and the
  safe areas need care; a tablet without Google Play may carry an old webview.

What the proof already does about it, as the pattern for #139: `touch-action: manipulation` on
everything tappable (no double-tap wait), 48 px minimum touch targets, safe-area padding that
uses Capacitor's `--safe-area-inset-*` variables on Android and `env()` elsewhere [X3], 16 px
inputs so iOS does not zoom, `content-visibility` so off-screen menu items are not painted, no
page rubber-band. The screen shows "Último toque guardado en N ms" (tap, write to SQLite, read
back) and has a "menú grande" switch that shows 280 dishes, so H2 measures instead of guessing.

### 4.6 Responsive rendering (founders' criterion c)

Checked in Chromium at 320x568, 390x844, 844x390, 820x1180, 1180x820 and 1440x900, and on the
iPad simulator: no horizontal scroll, no touch target under 48 px, one column with the order
pinned at the bottom on a phone and a tablet in portrait, two columns (menu and order side by
side) on a phone on its side, a tablet in landscape and a desktop window. The menu grid uses
`auto-fill`, so it goes from 2 to 7 columns with no breakpoint. Light and dark follow the system.

Known rough edge: on the smallest phones (320 px wide) the pinned order takes half the screen.
The real order screen (#164) should collapse it to a bar there. Rotation on a physical device
and the on-screen keyboard are in H1 and H2.

## 5. Who stands behind each layer (founders' criterion b)

| Layer | What | Maintainer | State on 2026-12-01 |
|---|---|---|---|
| UI | React 19.3 | Meta | active |
| Build and tests | Vite 8.4, Vitest 5.1 | VoidZero and the Vite team | active |
| Language | TypeScript 6.0 | Microsoft | active (7.0 exists; see section 7) |
| Phone and tablet shell | Capacitor 8.6.3 | Ionic, owned by OutSystems since 2022; a named team and a public roadmap [C1][C2] | 9.0.0 came out on 2026-11-30; we stay on 8 until the plugins follow |
| Desktop shell | Tauri 2.13 | The Tauri Programme inside the Commons Conservancy, a non-profit; not a large company [T2] | released 2026-11-28 |
| Printing | our code over Network.framework, `java.net.Socket`, Rust `std::net` | Tamal; the APIs are Apple's, Google's and the Rust project's | tested on every target |
| Database engine | SQLite | the SQLite project | the same engine in all drivers |
| Database bridge, iOS and Android | `@capacitor-community/sqlite` | a community organisation; recent commits are by one person (Robin Genz) | 8.1.1 from August 2026, fixes merged 2026-11-27 |
| Database bridge, desktop | `rusqlite` 0.43 and our two commands | community project; the usual SQLite binding in Rust | released 2026-11-15 |
| Database, browser | `@sqlite.org/sqlite-wasm` | the SQLite project itself | 3.54.1 |
| Secure storage (device token) | our code over the Keychain (Swift) and the Android Keystore (Java), in `packages/capacitor-device`; on desktop the `keyring` crate 3.6 over the login Keychain and the Windows Credential Manager | Tamal; the stores are Apple's, Google's and Microsoft's; `keyring` is the usual Rust crate for this (open-source-cooperative) | built in #141 (`08-pairing-and-login.md`, section 3). Proven on macOS and Windows in CI, and in the iOS simulator on a Mac (not in CI); never run on Android (H15), nor on a real iPhone (H14) |
| Updates | the stores | Apple, Google, Microsoft | section 6 |

Where this is thinner than Flutter: two shells from two mid-sized organisations instead of one
framework from Google. Where it is the same: the plugins. What we do about it:

- The two calls that would stop a restaurant, printing and saving, sit behind our own small
  interfaces (`sendToPrinter`, `LocalDb`), so a dependency can be replaced without touching a
  screen. Printing has no third-party dependency at all.
- If `@capacitor-community/sqlite` stalls, the replacement is a plugin of ours over the SQLite
  that iOS and Android already ship, the same shape as the printer plugin. About two days.
- Secure storage for the device token is ours over Keychain and Keystore (about 80 lines per
  platform, `packages/capacitor-device`, #141) rather than a one-maintainer plugin for the
  thing that guards the tenant's data.
- No third-party live-update service in the MVP. Updates come from the three stores.

## 6. Installs and updates

Recommendation in one line: **the public store on every platform, free to download, no purchase
inside the app, sign-up on the web; the web app as the zero-install fallback.**

### 6.1 Per platform

| Platform | Recommended | Fallback | Why |
|---|---|---|---|
| iPhone, iPad | Public App Store listing. TestFlight for the pilots. | none | Restaurants look for the app by name. A public listing is also proof that the product is real. |
| Android | Google Play, from an **organisation** account. | A signed APK on our site for tablets without Google Play. | A personal Play account created after November 2023 must run a closed test with 12 testers for 14 days before it can publish; an organisation account does not, but needs a D-U-N-S number, so start that paperwork now [G1][G2]. |
| Windows | Microsoft Store, packaged as **MSIX**. | A signed installer on our site with the Tauri updater. | The Store signs MSIX packages for free and shows no SmartScreen warning; registration is free for individuals (since September 2025) and companies (since May 2026) [W1][W2][W2b]. |
| Mac | Mac App Store. | A notarized download with the Tauri updater. | Same Apple account and review as iOS, and Apple delivers the updates. Few restaurants will run the POS on a Mac; owners can use the web app. |
| Any browser | The web app, installable as a PWA. | | Zero install. Right for the ERP and as "any phone continues". It cannot print (4.1) and its storage is weaker (4.2). |

Details worth knowing before #145:

- **Windows signing outside the Store.** Azure Artifact Signing, Microsoft's cheap option, is
  only open to organisations in the USA, Canada, the EU and the UK, so not to a Mexican company.
  That leaves an OV certificate from a certificate authority: Microsoft's own page puts it at
  about 150 to 300 US dollars a year, the key must live on a hardware token or cloud HSM, and
  new files still show SmartScreen warnings until the publisher has a reputation. EV
  certificates stopped skipping SmartScreen in 2024 and are not worth their price [W1].
- **Tauri does not produce MSIX** itself (planned for version 3) [W3]. Microsoft's `winapp` CLI
  has a Tauri guide and outputs a Store-ready bundle [W4]. This is untested by the spike: the
  CI build makes an NSIS installer. Budget half a day in #145, with Electron's MSIX support as
  the escape route.
- **Android tablets without Google Play** (some cheap tablets, Huawei, Amazon Fire): the APK
  works, but the app depends on the tablet's Android System WebView, which Play normally keeps
  current. Check the webview version at start and show a clear message below a minimum. The
  hardware list (#224) should prefer tablets with Google Play.
- **Sideloading rules are changing.** Google now requires apps installed on certified Android
  devices to come from a verified developer, enforced in four countries since September 2026
  and worldwide in 2027 [G3]. A verified Play Console account covers it.
- **Apple Business Manager, custom apps, unlisted apps.** Not worth it now. A custom app is
  only visible to organisations we name, and each restaurant would need its own Apple Business
  account; an unlisted app is a public app hidden from search, reachable by link [A4][A5]. Both
  remove the "search the store, install" path we want. Apple Business Manager matters later, for
  chains that manage their iPads centrally (it is available in Mexico).

### 6.2 What store review will ask of a POS

- **Payments.** Charging a diner for food is a payment for physical goods and services. Apple
  requires those to use "purchase methods other than in-app purchase" (guideline 3.1.3(e)) and
  Google says Play billing "must not be used" for them [A1][G4]. So the POS is fine. The risk is
  **our own subscription**: it is a digital service, and selling it inside the iOS or Android
  app would fall under in-app purchase rules. The safe design, and the usual one for business
  apps in the stores: the app has no prices, no plans and no "buy" button. A restaurant becomes
  a customer on the web or through us. Apple allows an app sold "directly by you to organizations" to give access
  to what they already bought (3.1.3(c)) [A1].
- **Login.** The whole app is behind a login, which is allowed because it has "significant
  account-based features". Review needs a working demo account and a live backend (2.1) [A1]:
  keep a demo tenant with the demo restaurant and say in the review notes that printing needs a
  printer on the local network and that the app works without one.
- **Account deletion.** If an account can be created in the app, Apple and Google both require
  a way to delete it from inside the app, and Google also wants a web link [A1][A3][G5]. With
  sign-up on the web only, the rule does not bind on day one, but add "Eliminar mi cuenta" to
  the owner's settings anyway: reviewers ask for it.
- **Not a web page in a box.** Apple rejects apps that are "a repackaged website" (4.2) [A1].
  Printing, the offline database and device pairing are the answer; say so in the review notes.
- **Local network.** iOS asks the user for permission to use the local network the first time
  the app prints. The reason text is set. Onboarding should explain it before it appears, and
  the printer screen should detect a refusal and say how to fix it in Settings.
- **Target versions.** Play requires new apps to target a recent Android API level [G6];
  Capacitor 8 targets 36. Keep Capacitor current once a year.

### 6.3 From "download" to "first device paired"

Fewest steps that respect the rules above:

1. **On the web** (or with us, during onboarding): the owner creates the account and the
   restaurant. One form: name, email, password, restaurant name.
2. **On each device**: install from the store and open. The first screen has two buttons:
   "Soy dueño o gerente" (login) and "Vincular este dispositivo".
3. **Pairing**: the owner's admin screen shows a short code (and later a QR). Typed on the new
   device, it downloads the snapshot and lands on the staff PIN screen. This is T7.
4. **Printer**: type the printer's IP, press "Prueba de impresión".

The owner's own phone needs only step 2 with a login. A waiter never has an account.

### 6.4 Updates that do not break a service in progress

- **The stores deliver updates.** iOS and Android normally install an update when the app is
  not in use, not under the user's fingers (confirm it in the pilots). That leaves one dangerous
  moment: an update that we make mandatory at 2 pm.
- **Never force an update during a shift.** The contract already has `min_app_version` and the
  `426` answer. Rules: the server keeps accepting the two previous versions; `min_app_version`
  only moves after a release has been fully rolled out for a week; a device that gets `426`
  pushes its outbox first, keeps selling offline, and asks for the update when the shift closes.
- **Staged rollout.** App Store phased release (7 days), Play staged rollout (a percentage), and
  the pilots first through TestFlight and a Play closed track [U1][U2]. Play's in-app update API
  can prompt for a flexible update at a quiet moment [U3].
- **The local database migrates forward only**, each migration in one transaction (already how
  `schema.ts` works), and a fresh snapshot is always a way out, because the server holds the
  truth for everything that has synced.
- **No code pushed outside the stores** in the MVP. Apple forbids downloading code that "changes
  features or functionality" (2.5.2) [A1]; live-update services exist within that rule, but they
  are one more vendor and one more way to break a Friday night. Revisit if review times hurt.

### 6.5 Kiosk mode (optional setup, documented, not built)

- **iPad:** Guided Access, in Settings, Accessibility. Triple-click to lock the iPad to Tamal,
  a passcode to leave. No account, no management, five minutes [K1]. For a chain: Single App
  Mode on supervised iPads, which needs Apple Business Manager and a device manager.
- **Android:** screen pinning, in Settings, Security: same idea, any tablet [K2]. A true kiosk
  (lock task mode) needs the tablet set up as a managed device from factory reset [K3]; offer it
  as a setup service later, not as a feature of the MVP.

## 7. JS workspace conventions

Later tickets inherit these. They are small on purpose.

| What | Choice |
|---|---|
| Package manager | **pnpm 11.29.0**, pinned in `package.json` (`packageManager`). Run through corepack: `corepack enable` once, then `pnpm`. Not pnpm 12 yet: the corepack shipped with Node 24 cannot start it. |
| Node | **24** (`.node-version`). |
| Workspace | `pnpm-workspace.yaml`: `apps/*` and `packages/*`. The folders are shared with the Python workspace: a folder with a `package.json` is a JS package, one with a `pyproject.toml` is a Python package. |
| Names | `@tamal/<name>`, private, version `0.0.0`. So far: `@tamal/app` (`apps/app`), `@tamal/api-client` (`packages/api-client`), `@tamal/money` (`packages/money`), `@tamal/pos-documents` (`packages/pos-documents`), `@tamal/escpos` (`packages/escpos`), `@tamal/tickets` (`packages/tickets`), `@tamal/capacitor-printer` (`packages/capacitor-printer`), `@tamal/capacitor-device` (`packages/capacitor-device`). |
| API | `@tamal/api-client`: the contract's models as types, and one `fetch` client for every operation (`createApiClient`). Its `src/generated/` is written by `pnpm generate:api` from the OpenAPI file (orval); a test fails when it is stale. Never type a model or a call by hand. |
| Internal packages | No build step: `exports` points at `src/index.ts` and the app's bundler compiles it. Depend on them with `"workspace:*"`. |
| TypeScript | **6.0, strict**, plus `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`. One `tsconfig.base.json`; each package extends it. Imports have no file extension. Not TypeScript 7 yet: `typescript-eslint` does not support it. |
| Tests | **Vitest**, files named `*.test.ts` next to the code. Tests that need a database use real SQLite (`node:sqlite`), not a mock. |
| Lint and format | **ESLint 10** (flat config at the root, `typescript-eslint` strict and type-checked, React hooks rules) and **Prettier** (100 columns, single quotes). Prettier only touches JS, TS, CSS and HTML. |
| Text for people | Mexican Spanish, in `apps/app/src/strings.ts`. No Spanish inside components. |
| Money | Integer centavos in code and in SQLite (`INTEGER` in `STRICT` tables). Formatting divides by 100 for display only. The type is `Centavos`, made with `centavos(2800)`; a quantity, a unit price, a percentage or a rate is a `DecimalString`, made with `decimal('1.5')`. A plain `number` or `string` does not fit either. Every amount of an order comes from `@tamal/money` (`packages/money`): `computeOrder`, once per change of the order. A screen never does arithmetic on money. |
| Native projects | `apps/app/ios`, `apps/app/android` (Capacitor, committed) and `apps/app/src-tauri` (Tauri). Run `pnpm --filter @tamal/app exec cap sync` after changing a plugin or the web build. |
| App id | `mx.tamal.app`, a **placeholder** (section 10). |

Commands, from the repo root:

```bash
pnpm install                       # once
pnpm check                         # lint + format check + typecheck + unit tests
pnpm test:e2e                      # the built app in Chromium and WebKit (05-app-shell.md, section 7)
pnpm generate:api                  # rewrite packages/api-client/src/generated after the OpenAPI file changed
pnpm --filter @tamal/app dev       # the web app on http://localhost:5173 (needs the mock API)
pnpm --filter @tamal/app build     # production web build in apps/app/dist
pnpm --filter @tamal/app exec cap sync ios    # copy the build into the Xcode project
pnpm --filter @tamal/app exec cap open ios    # then Run in Xcode
```

The API address comes from `VITE_API_BASE_URL` at build time (`apps/app/.env.example`; default
`http://127.0.0.1:8600`, the mock) and can be changed on the device: "Diagnóstico del
dispositivo" on the first screen, then "Ajustes de la prueba".

How the app is organised, and the rules for adding a module or a screen: `05-app-shell.md`.

`pnpm check` needs uv: the tests of `@tamal/api-client` and of the app's local store start
the mock API on a free port and call it, and the tests of `@tamal/money` and
`@tamal/pos-documents` ask the Python money rules and the Python merge engine for the same
orders (without uv they are skipped on a developer's machine, and fail in CI).

CI: the `JS` job in `ci.yml` runs lint, format check, typecheck, tests and the web build on
every pull request, and the `App in a browser` job runs the built app in Chromium and WebKit.
`app-builds.yml` builds and tests the native targets when `apps/app` or the JS packages change.

One change to the Python side: `pyproject.toml` now lists the uv workspace members one by one,
because uv refuses a folder under `apps/*` that has no `pyproject.toml`. A new Python package
needs a line there (it already needed one in `mypy_path`).

## 8. Risks

| Risk | How likely | What we do |
|---|---|---|
| The webview feels slow on cheap Android tablets | unknown until H2 | Measure first (H2). Publish a hardware list with tested tablets (#224). If it fails: Flutter for the POS is the fallback; `packages/escpos` logic, the SQL schema and the API contract carry over, the screens do not. |
| A printer brand does not behave like Epson (code pages, cut, Star's own command set) | likely for some models | The printer profile is data. Test Epson and Star in #167 and list supported printers. Star printers must be set to ESC/POS mode or get their own encoder. |
| `@capacitor-community/sqlite` slows down or breaks on a Capacitor upgrade | possible: one active maintainer | It sits behind `LocalDb`. Replace with our own plugin over the system SQLite (about two days). |
| Capacitor 9 arrives with breaking changes | certain, it is out | Stay on 8.6 (maintained). Upgrade in a quiet week once the SQLite plugin supports it. |
| Tauri: Rust in the build, two different webviews on desktop (WKWebView, WebView2), no MSIX | moderate | CI builds and tests it; nobody needs Rust locally. Electron is a drop-in replacement for the shell if this bites. |
| Store rejection over payments or account rules | low if 6.2 is followed | No purchase flow in the app; demo account; account deletion in settings. |
| Data loss in the browser build | real | The web POS is a fallback. Sync early and often; show a warning when storage is not persistent (the proof does). |
| The page of the desktop shell can run any SQL through `db_query` and `db_batch` | acceptable while the page only runs our own bundled code | Since #139 the built page carries a content security policy (`apps/app/vite.config.ts`): scripts and styles only from the app, so nothing injected can reach those commands. It still allows any `https:` connection, for the tunnel of the hardware checks: narrow it to the API's address in #145. Never load remote pages in the app window. |
| A second developer cannot build iOS | certain without a Mac | CI builds the simulator app; device builds and store uploads need a Mac with Xcode 26 (#145). |

## 9. Hardware checklist for Guillermo

Nothing below could be proven without real devices. Each item is about 15 minutes.

**Once, before starting (about 15 minutes):**

1. Start the mock API: `uv run uvicorn tamal_mock_api.app:app --port 8600`.
2. Give it an HTTPS address the devices can reach, for example
   `cloudflared tunnel --url http://localhost:8600`. Copy the `https://...` address. (Plain
   `http://` to a laptop is blocked on Android and unreliable elsewhere.)
3. Plug the printer into the same network as the devices and print its self-test page (hold
   FEED while turning it on): it shows the printer's IP address.
4. Download the builds from the latest green "App builds" run on GitHub (Artifacts, kept for 14
   days): the Android APK and the Windows installer. The Mac app is there too.

On every device, tap "Diagnóstico del dispositivo" on the first screen (checks H1 to H3 and H13
are done there; no login is needed), open "Ajustes de la prueba", paste the HTTPS address in
"Servidor", type the printer's IP in "Impresora", press "Guardar". Since #141 an installed app
opens on "Vincula este dispositivo": the link to the device check is at the bottom of it. Do
these checks before pairing the device (H14 to H17 pair it): on a paired device the device
check is behind a PIN and its server address cannot be changed.

Checks H4 to H12 are of the printers screen of #167 (`07-printing.md`): go back, tap "Soy dueño
o gerente: entrar con mi cuenta", choose the demo role "Dueño", and open "Dispositivos",
"Impresoras". They need an installed app (the
APK, the Windows installer or a build from Xcode): in a browser that screen can only say that
it cannot reach a printer.

| # | Device | Do this | Pass when |
|---|---|---|---|
| H1 | iPad or iPhone | Open `apps/app/ios/App/App.xcodeproj` in Xcode, pick your team under Signing, run on the device. Save the settings. Tap three dishes. "Imprimir comanda". Then airplane mode with Wi-Fi off, close the app from the app switcher, open it again, tap two more dishes. Wi-Fi on, print. | iOS asks for local network access once. The ticket prints with `ñ` and accents. Offline, the menu and the order are still there and the status says "Sin conexión". |
| H2 | **Mid-range Android tablet** (the one a restaurant would buy) | Install the APK. Same steps as H1. Then switch on "Menú grande", fling the list up and down, tap dishes quickly, rotate the tablet, open the keyboard in the settings. | It prints and survives offline like H1. Scrolling 280 dishes does not stutter. "Último toque guardado" stays under 50 ms. Cold start to a usable menu is under 2 seconds. Nothing hides under the status bar or the navigation bar in either orientation. **This is the condition of section 1.** |
| H3 | Windows laptop | Run the installer (Windows will warn: it is not signed yet; "Más información", "Ejecutar de todas formas"). Same steps as H1; "offline" is Wi-Fi off. Resize the window from narrow to full screen. | It prints and survives offline. The layout goes from one column to two without breaking. |
| H4 | **Epson printer** (#167) | Sign in as owner. "Dispositivos", "Impresoras", "Agregar impresora": name "Cocina", the printer's IP, "Epson", the paper it has. Wait for the label on its card. "Prueba de impresión". | The card says "Lista", then "Impreso". On paper: `Acentos: á é í ó ú ü ñ Á É Í Ó Ú Ü Ñ ¿? ¡!` and `AÑO NUEVO, ¿MÁS PIÑA? ¡SÍ!` with every letter right; **the ruler `1234567890…` fills exactly one line** (if it breaks in two: "Editar", "Ajustes finos", fewer columns; if a margin is left at the right: more; a TM-T88 is 42, a TM-T20 is 48); `$1,234.50` touches the right edge; GRANDE is double size; INVERTIDO is white on black; the paper is cut. Note the model and the column count that fits. |
| H5 | **Star printer**, and one cheap generic printer (#167) | The same with "Star en su modo" (how a Star leaves the factory); if nothing sensible prints, with "Star en modo ESC/POS". For the generic one: "Otra marca". On each, edit the printer, "Ajustes finos", "Timbre": "El de la impresora", save, and print the test again. | The same paper as H4, and one of the two Star choices works: note which, and the model. If accents are wrong: try the other choices of "Acentos y ñ" and note the one that works ("Sin acentos" must always be legible). Generic: note whether a stray `.` appears at the top of the ticket, and whether the beeper rings. Star: note whether the card says "Lista" (it answers) or "Conectada" (it does not). |
| H6 | Any printer: **what it says about itself** (#167) | (a) Open the cover, press "Revisar" on its card, then "Prueba de impresión". Close it, "Reintentar" in the red bar's list. (b) Take the paper out and do the same. (c) Switch the printer off, "Prueba de impresión"; switch it on, "Reintentar". | (a) "Tapa abierta" on the card; the test does not print and a red bar says "1 ticket sin imprimir"; after closing, one test page comes out, once. (b) The same with "Sin papel". (c) "No responde" within about 8 seconds, then one page after the retry. If the card only ever says "Conectada", the printer does not report its state: note the model, and what the app said in (a) and (b). |
| H7 | Receipt printer with a **cash drawer** (#167) | In "Qué se imprime en cada una", choose this printer for "Cuentas y tickets de venta". Press "Abrir cajón" on its card. Then in "Así salen los tickets" choose "Ticket de venta" and this printer, and "Imprimir este ejemplo". | The drawer opens both times, and no paper comes out for "Abrir cajón". If it does not open: "Editar", "Ajustes finos", "Cajón de dinero": "Conector 2", and note the model. |
| H8 | iPad | Settings, Accessibility, Guided Access: lock the iPad to the app, print a ticket, leave with the passcode. | Printing works while locked. Five minutes of setup, written down for the onboarding guide. |
| H9 | Every ticket on paper (#167) | With a printer on 80 mm and one on 58 mm paper if you have both: in "Así salen los tickets" print each example on each: Comanda, adición, cancelación, Precuenta, Ticket de venta, Ticket: cuenta dividida, Corte de caja. | Each is the same, line for line, as its preview on the screen. No line breaks in the wrong place, amounts line up at the right, "ADICIÓN" and "NO PREPARAR" are white on black, the kitchen printer rings if it has a beeper. Keep the papers: they are the first thing to show a restaurant. |
| H10 | **A ticket cut short** (#167) | Print "Corte de caja" (the longest) and, while it prints, (a) switch the printer off; next time (b) open the cover; next time (c) let a nearly empty roll run out. | Each time the app says "Revisa el papel" and prints nothing more by itself. "Reimprimir" gives a whole ticket with **REIMPRESIÓN** at the top and at the bottom. If the app said "Impreso" or "Enviado" for a ticket that is not whole, note the printer: that is the case this whole design exists to prevent. |
| H11 | **The tablet off the Wi-Fi** (#167) | Switch the tablet's Wi-Fi off. "Prueba de impresión". Wi-Fi on, "Reintentar". Then send a test and close the app from the app switcher at once; open it again. | "Este dispositivo no alcanza a la impresora" (on an iPad, also the hint about the local network), then one page after the retry. After the forced close: the job is in the list as "Revisa el papel" or "No se imprimió", and nothing prints by itself. On an iPhone or iPad the first print asks once for local network access: refuse it once on purpose and check that the message tells where to allow it. |
| H12 | Two printers (#167) | Add both. Switch one off, print its test, and in the list choose "Mandar a" the other one. | The page comes out on the second printer, laid out for its paper, without the REIMPRESIÓN mark, and the first printer prints nothing when it is switched back on. |
| H13 | **The Android tablet of H2**, then the iPad | In "Diagnóstico", open "Base de datos local" and note the lines "Motor" and "Guardado en disco". Press "Prueba de escritura (10 s)" and let it finish. Press it again and, while it counts, close the app from the app switcher (or hold the power button and turn the tablet off). Open the app, "Base de datos local", "Revisar base de datos". | The first run says how many changes it saved and how long each took: note both (the target is 20 ms or less each on the tablet). After the cut the check says "Base de datos íntegra". If it lists problems instead, copy them: that is a bug to fix before any pilot. This is the one target where the local database (#142) was never run. |
| H14 | **iPhone or iPad**: the Keychain (#141) | Start the mock API as above. In the device check set "Servidor", go back, tap "Vincular este dispositivo", type any six digits and a name, "Vincular", "Entrar con PIN". Enter as Ana (3333, then "Entrar"). Close the app from the app switcher and open it. Then restart the iPad, unlock it, and open the app. Then delete the app, install it again and open it. | After pairing: the lock screen with the four demo people. After closing and after the restart: the lock screen again, at once, with no network needed (airplane mode is a good test). A wrong PIN makes the phone give its "refused" touch (an iPad has no motor). After the reinstall: "Este dispositivo estaba vinculado, pero sus datos ya no están aquí…" and the code form: the Keychain kept the credential and the app noticed its database is new. If instead it says "No pudimos leer la credencial", note the iOS version. |
| H15 | **The Android tablet of H2**: the Keystore (#141) | The same as H14. Then: Settings, Apps, Tamal, Storage, "Clear storage", and open the app. | The same as H14 up to the restart. A wrong PIN vibrates. After "Clear storage": the code form of a new device (the Keystore key stays, the sealed credential went with the storage). If the app ever opens on "No pudimos leer la credencial", note the tablet's make and Android version: that is the Keystore not answering. |
| H16 | **A Mac and a Windows PC**: the system's credential store (#141) | Install the app, pair it as in H14, quit it and open it. On the Mac open "Acceso a Llaveros" and search `mx.tamal.app`; on Windows open "Administrador de credenciales", "Credenciales de Windows". Install a newer build over it and open it. | The lock screen after quitting. One entry named `deviceCredential` under `mx.tamal.app`, whose value is not shown without the Mac's password. After the newer build: still paired. If the Mac asks "Tamal quiere usar tu información confidencial…", note it: the build is not signed with a stable identity yet (#145), and "Permitir siempre" is the answer until it is. |
| H17 | **The lock screen with a real hand** (#141), on the iPhone, the iPad and the Android tablet | Pair the device. With one hand, as a waiter holds a phone: choose a name and type a PIN with the thumb. Type five wrong PINs. Turn the device. On the iPad open a second app in Split View. Turn on VoiceOver (iOS) or TalkBack (Android) and enter with a PIN. Connect a keyboard to the iPad and type a PIN and Enter. Leave it for three minutes. | Every key of the pad is under the thumb without moving the hand, and nothing is under the notch or the home indicator, in both orientations and in Split View. After five wrong PINs: "Demasiados intentos. Espera 1 min." and the keys are greyed; closing the app does not clear it. The screen reader says "1 dígito escrito", "2 dígitos escritos": never the digits. The keyboard's digits, Backspace and Enter work. After three minutes the lock screen is back. Note anything that needed a second tap. |

Write what hurt next to each line. Then set T3 to `accepted` or reopen it.

## 10. Open questions for the founders

1. **Is "network printers only" acceptable for the pilots?** USB on Windows and Android is the
   next step and is not built. If the pilot restaurants have USB receipt printers on a PC, #167
   must grow by about two days.
2. **Flutter was the close second.** It scores higher on native feel and on one-company
   backing; it costs a new language, a weaker browser ERP and a slower start. The spike kept
   React because of the team and the ERP. Confirm, knowing H2 can still overturn it.
3. **Tauri or Electron for desktop.** Tauri is proven here and is small; Electron is better
   backed, needs no Rust and has MSIX packaging. The shell is thin either way. Decide by #145.
4. **The app id** (`mx.tamal.app`) and the legal entity that owns the store accounts. Neither
   can change after the first upload. The organisation accounts (Apple, Google Play with a
   D-U-N-S number, Microsoft) take days to weeks: start now.
5. **Sign-up in the app or on the web only?** The recommendation is web only for the MVP. An
   in-app sign-up is one step shorter for a new restaurant but brings the account-deletion and
   in-app-purchase rules into review on day one.
6. **Does the POS in a browser need to print?** Today it cannot. If it must, the paths are a
   small local print service or printers with their own HTTP interface, both later work.

## Sources

Checked on 2026-12-01. Version numbers and dates of packages come from the npm, pub.dev and
crates.io registries and from the GitHub API on that day.

- [A1] App Review Guidelines (2.1, 2.5.2, 3.1.3(c), 3.1.3(e), 4.2, 5.1.1(v)): https://developer.apple.com/app-store/review/guidelines/
- [A3] Offering account deletion in your app: https://developer.apple.com/support/offering-account-deletion-in-your-app
- [A4] Unlisted app distribution: https://developer.apple.com/support/unlisted-app-distribution
- [A5] Intro to content distribution, custom apps (Apple Platform Deployment): https://support.apple.com/guide/deployment/intro-to-content-distribution-depe1553f932/web
- [C1] The Road to Capacitor 9 (Ionic blog, 2026-08-28): https://ionic.io/blog/?p=6904
- [C2] Announcing Capacitor 8, Swift Package Manager by default (2025-12-08): https://ionic.io/blog/announcing-capacitor-8
- [D1] WebKit, Updates to Storage Policy (2023-08-10): https://webkit.org/blog/14403/updates-to-storage-policy/
- [D2] Tauri SQL plugin, "Add support for transactions", open: https://github.com/tauri-apps/plugins-workspace/issues/886
- [E1] `@capacitor-community/electron` on npm, last release 5.0.1 on 2023-09-21: https://www.npmjs.com/package/@capacitor-community/electron
- [F1] Flutter and Dart's 2026 roadmap: https://flutter.dev/blog/flutter-darts-2026-roadmap
- [F2] Impeller rendering engine: https://docs.flutter.dev/perf/impeller
- [F3] pub.dev publishers of `sqlite3`, `drift`, `flutter_secure_storage`, `flutter_blue_plus`: https://pub.dev/packages/sqlite3
- [G1] Play Console, app testing requirements for new personal accounts: https://support.google.com/googleplay/android-developer/answer/14151465
- [G2] Play Console, required information to create a developer account: https://support.google.com/googleplay/android-developer/answer/13628312
- [G3] Android developer verification: https://developer.android.com/developer-verification/guides
- [G4] Google Play Payments policy: https://support.google.com/googleplay/android-developer/answer/9858738
- [G5] Google Play account deletion requirements: https://support.google.com/googleplay/android-developer/answer/13327111
- [G6] Google Play target API level requirement: https://developer.android.com/google/play/requirements/target-sdk
- [K1] Use Guided Access with iPhone and iPad: https://support.apple.com/en-us/111795
- [K2] Pin and unpin screens (Android Help): https://support.google.com/android/answer/9455138
- [K3] Lock task mode: https://developer.android.com/work/dpc/dedicated-devices/lock-task-mode
- [P1] Apple Technical Q&A QA1657, Bluetooth LE accessories do not need MFi: https://developer.apple.com/library/archive/qa/qa1657/_index.html
- [P2] Epson MFi printers, iOS app approval process: https://epson.com/Support/wa00791
- [R1] How to upgrade to Expo SDK 58 (2026-10-21): https://expo.dev/blog/how-to-upgrade-to-sdk-58
- [R2] `react-native-macos` on npm, 0.83.0 on 2026-09-30: https://www.npmjs.com/package/react-native-macos
- [R3] Shopify Engineering, Back to native (2026-09-10): https://shopify.engineering/back-to-native
- [T1] Tauri 2.0 release candidate announcement, on mobile: https://v2.tauri.app/blog/tauri-2-0-0-release-candidate/
- [T2] Tauri governance: https://tauri.app/about/governance/
- [U1] App Store Connect, release a version update in phases: https://developer.apple.com/help/app-store-connect/update-your-app/release-a-version-update-in-phases
- [U2] Play Console, staged rollouts: https://support.google.com/googleplay/android-developer/answer/6346149
- [U3] Play in-app updates: https://developer.android.com/guide/playcore/in-app-updates
- [W1] Microsoft Learn, code signing options for Windows app developers (2026-10-29): https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options
- [W2] Windows Developer Blog, free Store registration for individuals (2025-09-10): https://blogs.windows.com/windowsdeveloper/2025/09/10/free-developer-registration-for-individual-developers-on-microsoft-store/
- [W2b] Windows Developer Blog, free Store registration for companies (2026-05-07): https://blogs.windows.com/windowsdeveloper/2026/05/07/publish-to-microsoft-store-as-a-company-now-with-free-registration-and-faster-onboarding/
- [W3] Tauri, Microsoft Store distribution and MSIX tracking issue: https://v2.tauri.app/distribute/microsoft-store/ and https://github.com/tauri-apps/tauri/issues/4818
- [W4] Microsoft Learn, winapp CLI guide for Tauri: https://learn.microsoft.com/en-us/windows/apps/dev-tools/winapp-cli/guides/tauri
- [X1] The comparisons found were vendor or personal blog posts without a stated method; none is cited as evidence.
- [X2] Odoo Point of Sale documentation ("web-browser-based", works during network outages): https://www.odoo.com/documentation/19.0/applications/sales/point_of_sale.html
- [X3] Capacitor SystemBars and safe-area variables: https://capacitorjs.com/docs/apis/system-bars
