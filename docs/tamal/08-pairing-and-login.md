# 08 - Pairing a device and logging in with a PIN

Date: 2026-12-01. Ticket: #141. A manager pairs a tablet to a location once; after that the
people of the restaurant open it with a PIN, with or without internet. This file says how that
works, where the device's credential is kept on each platform, what an attacker with the tablet
in hand can and cannot do, and what the next tickets need to know.

**What exists:** pairing with a manager's code and the first download; the device credential in
each platform's protected store; the lock screen (who are you, and your PIN) checked on the
device; the wait after wrong PINs; locking by itself; what a device does when it was un-paired;
the back-office screen that makes a code and un-pairs a device.
**What does not:** the account login (#140: the demo roles still stand in for it), a manager's
PIN to authorise a void (#168, which uses `auth.pin.check` from here), encryption of the local
database. (The push of what a device sold, #143, is built: `06-local-data.md`, section 11.)

## 1. Where things are

| What | Where |
|---|---|
| Is this device paired, to what, and its credential | `apps/app/src/pairing` (`pairing.ts`, `credential.ts`); `services.pairing` |
| Checking a PIN, the waits, the PIN session, locking by itself | `apps/app/src/pin` (`verifier.ts`, `throttle.ts`, `pinAuth.ts`, `autoLock.ts`); `services.auth.pin`, `services.autoLock` |
| The two ways in behind one `AuthProvider` | `apps/app/src/session/appAuth.ts`; `services.auth` |
| The screens | `screens/pairing` (`/vincular`), `screens/lock` (the lock screen and `PinPad`), `screens/EntryScreen.tsx` (what `/entrar` shows) |
| The back office: make a code, un-pair a device | `modules/devices/paired` (`/dispositivos/vinculados`) |
| The protected store, per shell | `platform/shells/*.ts`, `platform/webSecrets.ts`; native: `packages/capacitor-device` (iOS, Android), `src-tauri/native/src/secrets.rs` (macOS, Windows) |

## 2. Pairing

```
manager, in the back office                 the new device
---------------------------                 --------------
Dispositivos > Vincular un dispositivo
POST /v1/devices/pairing-codes  -> 482913   /vincular: types 482913 and a name ("Caja 1")
                                            POST /v1/devices/pair  -> device token
                                            the token goes to the protected store
                                            GET /v1/pos/snapshot (with the token) -> SQLite
                                            "Listo" -> /entrar: who are you, and your PIN
```

An installed app that is not paired opens on `/vincular`. A browser opens on the account sign-in
(`/entrar`), which has "Vincular este dispositivo": in a browser the app is first the back
office. A paired device always opens on its lock screen.

**There is no half-paired device.** What a device knows about its pairing is ONE value in the
protected store (the token and the facts that came with it), written in one call. So at any
moment a device is in exactly one of these states (`PairingState`):

| State | Means | What the person sees |
|---|---|---|
| `unpaired` | No credential. | The code form. |
| `paired`, no data yet | Credential, and the first snapshot is not on the device. | "Preparando este dispositivo": the steps, and the download going on. |
| `paired`, with data | A point of sale. | The lock screen. |
| `paired`, `revoked` | The server said this device is no longer paired. | What happened, what is still on the device, and "Vincular de nuevo". |
| `unpaired`, `lostData` | A credential whose database is gone (the app was reinstalled; on iOS the Keychain outlives the app). | The code form, saying why. |
| `unavailable` | The protected store did not answer, or a paired device's database cannot be opened where it keeps things. Nothing is decided. | An error with "Intentar de nuevo". Never the code form. |

What happens when things go wrong:

| What | What the device does |
|---|---|
| Wrong code, or an expired one | "Ese código no es válido…", the code is cleared, nothing changed. (The contract gives one answer for both: section 8.) |
| A code that was used | "Ese código ya se usó…". |
| No network | "No hay conexión… no se vinculó nada." The code stays typed: it is still good for some minutes. |
| The server accepted the code and the credential could not be saved | "…no pudo guardar su credencial. Pide un código nuevo." The device is not paired. The code is spent (section 8, gap 2). |
| The app is closed, or the network drops, during the first download | The device is paired. When it opens again it shows the download and goes on by itself: nothing is typed twice, and the lock screen does not open on a device with nothing on it. |
| A manager un-pairs the device | Its next sync is answered `401 unauthenticated`. The device asks once more; if the answer is the same it marks itself un-paired, ends the session, and shows the explanation. **Nothing on it is deleted**: the screen says how many changes were never sent, and they are sent when the device is paired again to the same location. "Volver a comprobar" asks the server again, and the device comes back by itself if the server knows it. |
| A `401` that is not the contract's (a Wi-Fi sign-in page) | Nothing: only the contract's own error body counts. |
| Pairing again, same location | New token, same data, same unsent work. No download. |
| Pairing again, another location, nothing waiting to be sent | The device moves: the snapshot of the new location replaces the old one. |
| Pairing again, another location, with changes of the first one waiting | Refused, and nothing is kept: those changes could never be sent with the new token. The form warns about them before a code is typed. The code is spent (gap 3). |
| Someone types another server's address in the device check | Not possible on a paired device (the field is read-only), and the token is tied to the address that issued it: `pairing.token()` gives nothing for any other. |

A device syncs for its location whoever is at the screen, also while it is locked: the sync
engine's `context` is the pairing's, not the session's.

## 3. Where the device credential lives

One interface, `platform.secrets` (`SecretStore`): `get`, `set`, `remove`. A value that is not
there is `null`; a store that could not be read rejects. The two are never confused, or a
Keychain that hiccuped would make a paired tablet look new.

| Platform | Where | What that gives | Limits |
|---|---|---|---|
| iPhone, iPad | The Keychain, a generic password, `AfterFirstUnlockThisDeviceOnly` (`packages/capacitor-device`, Swift) | Encrypted with keys tied to this device's hardware and its passcode. Not in a backup, not in iCloud, never on another device. Readable with the screen locked, so the device syncs in the background. | It outlives the app being deleted: a reinstalled app finds the credential and no database, and asks to be paired again. An iPad with no passcode has weaker protection: set one. |
| Android | Encrypted with AES-256-GCM by a key that lives in the Android Keystore and cannot be exported; the encrypted text is in the app's private preferences (`packages/capacitor-device`, Java) | What is on the disk is useless without the key, and the key never leaves the tablet (it is in secure hardware where the tablet has it). A backup restored on another tablet brings text nothing there can open: it is treated as "not paired". | A rooted tablet can ask the Keystore as the app. |
| macOS, Windows | The system's credential store: the login Keychain, the Credential Manager (`src-tauri/native/src/secrets.rs`, through the `keyring` crate) | Encrypted on disk with the user's login. Other users of the computer cannot read it. | Any program running as the same user can ask for it. A Mac build that is not signed with a stable identity makes macOS ask "Tamal wants to use your confidential information" after an update: sign it (#145). |
| Browser | AES-256-GCM with a key made by WebCrypto as **not extractable**, both in IndexedDB (`platform/webSecrets.ts`) | The token is not readable text in `localStorage`, and no script can read the key itself. | **This is not a protected store** (`isProtected` is false). A script running inside the app could ask for the token to be decrypted (the build's content security policy is what keeps scripts out). Someone with the browser's profile folder has both the key and the value. The browser may delete all of it. A browser is the fallback POS, not the recommended one. |

The credential is never in the preferences, never in the SQLite documents, never in a log, and
never in an error message. Tests check each: `pairing.test.ts` and `mock-api.test.ts` search the
preferences and every table for the token, and `e2e/pairing/pairing.spec.ts` reads the browser's
storage after a real pairing.

The token is only sent to `/v1/pos/*` (the client sends `deviceAuth` to the operations that ask
for it), and only to the server that issued it.

A paired device needs a database that keeps things. In a browser, when another tab holds the
database file, SQLite falls back to memory: a device is not paired on that (the code is not
spent), and a paired device says "No pudimos abrir los datos de este dispositivo" instead of
opening empty. Two fixes in the browser driver came out of this (`db/drivers/wasm.worker.ts`):
it waits a moment for the file a reloaded page has not let go of, and it no longer lets SQLite
delete the database when the file is busy (`preserveOnInitFailure`).

## 4. Logging in with a PIN

The snapshot brings each person with a **verifier** (`PosStaff.pin`), never a PIN:

```
verifier = { algo: "pbkdf2-sha256", iterations (100,000 or more), salt, hash }
hash     = PBKDF2-HMAC-SHA-256(the PIN's digits, salt, iterations), 32 bytes
```

The device derives the same bytes from what was typed and compares them. The work is done by
the browser engine's own code (WebCrypto `deriveBits`), off the thread that draws the screen:
100,000 rounds take a few tens of milliseconds and never freeze a tap. The comparison looks at
every byte whatever it finds. A verifier the app does not understand (another scheme, fewer
rounds than the contract allows, more than 5,000,000) is refused, not guessed at.

The lock screen: the people of the snapshot who are active; tap a name, type the PIN. On a
phone it is one step at a time and the pad sits low, under the thumb. From 760 px of app width
the people and the pad are side by side. A hardware keyboard works: digits, Backspace, Enter,
Escape.

**How many digits.** A PIN has 4 to 6 digits and the verifier does not say how many (gap 7). So
the first time a person gets in on a device they press "Entrar". The device then remembers the
length of that PIN, and from then on enters by itself at the last digit. A new PIN forgets it.

**Wrong PINs** (`pin/throttle.ts`). Per person, not for the whole device:

| Wrong PINs in a row | Wait before the next try |
|---|---|
| 1 to 4 | none ("Te quedan 3 intentos") |
| 5 | 1 minute |
| 6 | 2 minutes |
| 7 | 5 minutes |
| 8 | 10 minutes |
| 9 or more | 15 minutes |

Only a right PIN, or a new PIN set by a manager, starts the count again. Waiting does not: after
the first wait, every wrong PIN locks again, at once and for longer. When a person gets in after
wrong tries, the app tells them: "Hubo 3 intentos fallidos con tu nombre…".

- It survives closing the app: an attempt is counted and saved before the PIN is checked.
- It ignores the tablet's clock: a wait is a number of milliseconds left, counted by a clock
  nobody can set, and saved every five seconds. The price: time with the app closed or the
  tablet asleep does not count towards a wait.
- One person's mistakes never lock the others, and the longest wait is 15 minutes, so nobody
  can lock a restaurant out of its own tablet.

**The session.** `services.auth.pin.signIn(staffId, pin)` gives a `SessionUser` whose `id` is
the staff id, whose permissions are `PosStaff.permissions`, and with `via: 'pin'`. The shell
shows the modules of that role, as for any session. A PIN session:

- is never saved: closing the app, or its process dying, is a lock;
- locks by itself after **3 minutes** without a tap or a key (`IDLE_LOCK_MS`), and when the app
  comes back after **60 seconds** out of sight (`BACKGROUND_LOCK_MS`), both in `pin/autoLock.ts`.
  The longer of two clocks counts, so neither a sleeping tablet nor a clock set back keeps a
  session open. Locking loses nothing: an order is in the local database from the first tap;
- is locked by hand from the account menu ("Bloquear y cambiar de usuario"): two taps to change
  person. The same person comes back to the screen they left; another person starts at their own;
- follows the server at the next sync: a new role takes effect, and a person who was
  deactivated, or whose PIN was changed, is signed out;
- sends the device token to `/v1/pos/*` and has no account token (gap 5).

## 5. The threat model

Who might attack, what stops them, and what does not. A PIN on a shared tablet is a way to know
who is at a trusted device. It is not a password, and four digits cannot be made into one.

### A waiter who wants the manager's PIN

| What they try | What happens |
|---|---|
| Guess it at the tablet | Four free guesses, then the waits above. A 4-digit PIN has 10,000 values. |
| Close the app, or kill it while it checks, to get more guesses | The attempt was counted before the check. Nothing is gained. |
| Set the tablet's clock forward to skip a wait | The wait does not read that clock. |
| Lock the manager out on purpose | At most 15 minutes, and only that manager. A new PIN from the back office clears it at the next sync. |
| Guess a little every day and never trigger a wait | **Partly defended.** The count starts again each time the manager gets in, so four guesses per manager login are free: about 12 a day against a manager who logs in three times. The manager is told, every time, how many wrong tries there were. A 6-digit PIN for managers makes this hopeless; a 4-digit one makes it slow, not impossible. |
| Watch the manager type | The screen shows dots, never digits; nothing on screen says which key was last. **Not defended:** watching the fingers. |
| Look at the device afterwards | The PIN is kept in a plain array outside the app's state, overwritten the moment it is handed over, and never becomes text. There is no text field, so no keyboard app, autofill or password manager sees it. Nothing is logged. A screen reader hears "2 dígitos escritos", never which. **Limit:** the JavaScript engine may keep a copy of memory it has freed; nothing in a web page can prevent that. |

### A stolen tablet

| What they try | What happens |
|---|---|
| Use the app | The lock screen. PINs they do not know, and the waits. |
| Keep selling as the restaurant | A manager un-pairs the device in "Dispositivos". Its token stops working on its next request and the device locks. **Not defended:** a stolen device that never goes online again never hears it was un-paired, and keeps opening with the PINs it has. It cannot send anything, but it shows what it holds: the menu, the day's open orders, the first names of the staff. |
| Copy the token off the device | iPhone, iPad, Android: it is in the Keychain or behind a Keystore key; copying the app's files does not give it. Desktop and browser: someone who can run programs as the user, or copy the browser's profile, can get it. Un-pair the device. |
| Copy the database and find the PINs | **Not defended.** The verifiers are in SQLite, which is not encrypted beyond what the system does for every app. Someone who can read the app's files (a rooted tablet, a desktop user, a browser profile) can try all 10,000 four-digit PINs in seconds, and all 1,000,000 six-digit ones in minutes: no number of PBKDF2 rounds makes a short PIN strong. After a theft, change every PIN. What would defend it: a verifier that needs a key held in the Keystore (gap 8), and encrypting the database with a key from the protected store (the SQLite plugin already bundles SQLCipher). |
| Get around the lock screen | Loading any address of the app without a session leads back to it. The device check is behind a PIN on a paired device. The server's address cannot be changed on a paired device. A restart is a lock. |

Set a passcode on the tablet itself and, for a tablet on a counter, pin the app to the screen
(Guided Access on an iPad, screen pinning on Android: `04-client-stack.md`, 6.5). That is what
keeps a thief out of the system settings and out of the files.

### Someone on the network, or a bad script

- The token travels in the `Authorization` header to the API only. The release ticket (#145)
  must make that `https` to one address; today the build also allows `http` to this machine,
  for the mock.
- A pairing code is six digits, lives a few minutes and works once. **The server** must slow
  down guesses at `/v1/devices/pair`: nothing in the app can (gap 11).
- The build's content security policy lets only the app's own scripts run. If one from outside
  ever ran inside the app it could ask the protected store for the token, exactly as the app
  does. That is the limit of any app whose screen is a web page.

### An insider with their own PIN

Every fact a person writes carries their staff id (`by`). The server cannot check that: the
device says who did it, and the server trusts a paired device (gap 6). What the PIN gives is
that the device itself only lets a person act as themselves.

## 6. Numbers and choices for the founders to confirm

1. **Idle lock: 3 minutes. Out of sight: 60 seconds.** Both are one constant each. A waiter's
   tablet could go lower; a cashier's station may want longer.
2. **Five wrong PINs: 1 minute, growing to 15, per person.** The ticket says "lock the device":
   this locks the person, so a prank cannot stop a restaurant from selling. Say so if the whole
   device should lock.
3. **A person who enters with a PIN sees every module their role allows**, also the back-office
   ones. Against the real API those have no token to call with (gap 5). Either a PIN session
   is the POS only, or the contract lets a device call the rest for a person.
4. **A restart always locks**, also for a cashier's fixed station.
5. **An installed app opens on pairing; a browser opens on the account sign-in.**
6. **The device check is behind a PIN on a paired device**, and its server address is read-only.

## 7. What the next tickets build on this

**#143 (outbox): built, and the two work together like this.**
`services.pairing.getState()` is the device (`deviceId`, `locationId`, `folioPrefix`); the push
request's `device_id` and `location_id` are those (the device id is the one of
`local.device.identity()`, which the pairing was made with, and the location is the one of the
snapshot on the device). The API client sends the device token to `pushPosChanges`. The pusher
runs while the device is locked (the engine's `context` is the pairing's). When the server
answers `401 unauthenticated` to a push, the push loop asks `auth.refresh()` once (a PIN
session answers from the device; nobody signed in answers "ended") and stops with its outbox
whole; the pull that follows in the same cycle gets the same answer, which reaches the sync
engine as `problem: 'unauthenticated'`; the pairing store checks it and locks the device.
Nothing clears the outbox on that answer. After a device is paired again the pairing tells the
engine, which wakes the push loop, and the same outbox is sent with the new token.
`q.outbox()` is what the un-paired screen counts.

On the lock screen the connection bar carries the outbox's line (how much waits, or that
something needs a look) without the "Ver" that opens the list, and a bar says how many tickets
did not print, without the list either: both lists are in the frame, behind the PIN.
Tests of the two together: `src/pairing/outbox.test.ts` (against the mock API) and
`e2e/pairing/attention.spec.ts`.

**#164, #165 (POS screens).** `useUser().id` is the staff id; `usePos()` already acts as it.
`useUser().via === 'pin'` tells a PIN session. Do not use `page.goto` in a browser test of a
PIN session: loading an address restarts the app, and a restart locks. Navigate by tapping, or
use `enterAs(page, 'ana')` from `e2e/pairing/device.ts` after each load. A screen must not keep
anything it cannot lose only in memory: the device may lock under it.

**#168 (manager PIN for a void).** `services.auth.pin.check(staffId, pin)` checks a PIN without
changing who is signed in, with the same waits. `screens/lock/PinPad.tsx` is the pad: give it
`onSubmit`, and it hands over the typed PIN as bytes that `check` overwrites.

**#140 (accounts).** Replace `demoAuth` inside `createAppAuth` (`session/appAuth.ts`). Its
tokens go in `platform.secrets`, which is now a real store on every shell. `/entrar` on a device
that is not paired is where the account login goes (`screens/EntryScreen.tsx`).

## 8. Found in the contract (v0.2)

Nothing in `packages/api-contracts` was changed. Each line is something the app had to work
around, for the contract ticket.

1. **`POST /v1/devices/pair` names no error for a wrong, an expired or a used code.** Only the
   general error body exists, and the mock accepts any six digits. The app reads `404`, `422`,
   `401` and `403` as "not valid" and `409` as "already used". It needs a code for each
   (`pairing_code_invalid`, `pairing_code_expired`, `pairing_code_used`).
2. **Pairing cannot be repeated safely.** If the answer is lost after the server spent the
   code, the device has no token and the code is gone. The same code from the same `device_id`
   should answer the same for a few minutes, or the operation should take an `Idempotency-Key`.
3. **The device learns the location only by spending the code** (`PairResponse.device.location_id`).
   It cannot refuse a code of the wrong location first. A way to look a code up, or an
   `expected_location_id` in `PairRequest`, would do.
4. **No answer says "this device was un-paired".** `401 unauthenticated` covers no token, an
   expired token and an un-paired device. The app takes two of them in a row on `/v1/pos/*` as
   un-paired. It needs its own code (`device_revoked`), and the contract should say whether a
   device token ever expires: there is no operation to renew one.
5. **A person who entered with a PIN has no way to call anything but `/v1/pos/*`.** `userAuth`
   is an account session only. A manager with a PIN sees "Reportes" and "Dispositivos" by their
   permissions, and those calls carry no token. The mock answers a call with no token as the
   owner, which hides it.
6. **The server cannot tell which person did something on a shared device.** `by` and
   `authorized_by` are what the device says. Nothing proves a PIN was typed.
7. **`PinVerifier` does not say how many digits the PIN has**, so the pad cannot enter at the
   last digit until it has seen that PIN work once. A `digits` field (4 to 6) would do.
8. **A PBKDF2 verifier of a 4 to 6 digit PIN protects nothing once it is copied** (section 5).
   A verifier that also needs a key of the device would. `iterations` has a minimum and no
   maximum: the app refuses more than 5,000,000.
9. **Neither `PairResponse` nor `PosSnapshot` says which restaurant (tenant) this is.** A PIN
   session has an empty tenant, and the lock screen shows the location's name alone.
10. **`Device.folio_prefix` is any text.** The local store accepts `^[A-Za-z0-9]{1,8}$`; the app
    refuses a pairing whose prefix does not fit, after the code is spent.
11. **Nothing says `/v1/devices/pair` is rate limited**, and it takes six digits with no login.
12. **The mock's `DELETE /v1/devices/{id}` un-pairs nothing** (it accepts any token), so the
    tests answer `401` in the server's place.
13. **No operation answers without a login.** The app's "does the server answer" check calls
    `GET /v1/me`, which a locked device sends with no token; a `401` counts as "it answers".

## 9. Tests, and what was not run

| What | Where |
|---|---|
| The verifier (against verifiers made like the server's), the waits, the PIN session, locking by itself | `src/pin/*.test.ts` |
| The pairing states: every refusal, a restart at each step, an un-paired device, another location, a reinstalled app | `src/pairing/pairing.test.ts` |
| The two ways in, and which token goes where | `src/session/appAuth.test.ts` |
| Pairing, the snapshot and the demo PINs against the real mock API | `src/pairing/mock-api.test.ts` |
| The same in a browser, Chromium and WebKit, at four sizes: pair, download, lock, wrong PIN, waits, right PIN, change person, roles, no network, un-paired, the keyboard, 200 % text, small and short screens, safe areas | `e2e/pairing/pairing.spec.ts`, `lock.spec.ts` |
| axe-core (WCAG 2.2 AA) on every screen and state, four sizes, light and dark | `e2e/pairing/accessibility.spec.ts` |
| Pictures: a phone, a small phone, a phone on its side, tablets, desktops, light and dark | `e2e/pairing/screenshots.spec.ts` |
| The desktop credential store, on macOS and Windows | `cargo test -p tamal-native` with `TAMAL_TEST_CREDENTIAL_STORE=1` (CI), and the real app in `scripts/desktop-smoke.mjs`: it saves a value, is killed, and finds it on the next run |
| Sealing a secret on Android (the envelope, with an ordinary key) | `packages/capacitor-device` JVM tests |
| The iOS Keychain, in a simulator | The real app in `scripts/ios-smoke.mjs`, signed to run locally: it saves a value through the plugin's Swift, is killed, and finds it on the next run. **Run on a Mac on 2026-12-01, not in CI:** CI builds the app unsigned, which has no Keychain, and only reports what it said (signed, the simulator's Keychain made the hosted machines too slow to finish). The plugin's own test bundle has no Keychain either, so there only what needs none is run |

**Not run anywhere:** the Keychain on a real iPhone or iPad, with its passcode and its
restart (H14), the Android Keystore at all (H15: it builds, and the app has never run on
Android), the credential store of an installed, signed desktop app across an update (H16), and
the lock screen with VoiceOver, TalkBack, a real thumb and a real haptic (H17). They are in `04-client-stack.md`,
section 9. Playwright's WebKit keeps no file storage, so in that engine the tests that restart
the app are skipped; Safari itself does keep it.

## 10. Dependencies added

| What | Why | Who keeps it |
|---|---|---|
| `keyring` 3.6 (Rust; features `apple-native`, `windows-native` only) | The macOS Keychain and the Windows Credential Manager from the desktop shell. It brings `security-framework` and Microsoft's `windows-sys`. | The usual credential-store crate in Rust (open-source-cooperative/keyring-rs). To review: version 4 exists and is a larger rewrite; 3.6 is the small one. |
| `@tamal/capacitor-device` (ours, in this repo) | The Keychain, the Android Keystore and the system's haptic, about 250 lines of Swift and Java. | Tamal. No third-party code: `04-client-stack.md` section 5 asked for exactly this. |

No new JavaScript dependency: the PIN check and the browser's encryption are WebCrypto.
