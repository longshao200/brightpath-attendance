# UI redesign

Look, motion, layout and navigation only. No API, database, permission, Zoom, Calendar or QR logic changed.
Builds on PR 469 (merged); `main` at `ed5f530` is merged in. Impact: DASH, TIM, CLS, QR, HIS, RPT, RF, INF.

## Where things live
- `app/globals.css`: colour, radius, shadow and font tokens. Light grey "Dark Mode" and Teacher colour formulas are unchanged.
- `app/design.css`: app shell, navigation, motion, sign-in pages, responsive tables and dialogs.
- `components/application-sidebar.tsx`: sidebar, icon rail, phone drawer and phone tab bar.
- `lib/view-history.ts`: Back, Forward and refresh.

## Font
Apple devices use the built-in SF Pro. Apple's licence does not allow serving SF Pro as a web font, so other
devices load Inter (`public/fonts/inter-latin.woff2`, SIL Open Font License, licence file beside it).

## Behaviour changes
- Each screen has an address such as `/#classes`. Back and Forward move between screens; refresh stays put. An address for a screen the account may not open shows the Dashboard. The server still checks every permission.
- Back closes an open dialog first, the same as Escape.
- The sidebar can be collapsed; the choice is remembered on that device. Tablets start collapsed.
- Phones have a bottom tab bar, and tables show as cards.
- Motion is switched off for people who set "reduce motion" on their device.

## Defects fixed
- Teacher Dashboard was wider than the screen (769 px on a 390 px phone; 1,037 px on an 820 px tablet).
- The Teacher timetable toolbar covered the open phone menu and took its taps.
- Live Attendance and Teacher Detail ran off the side on phones.
- The closed phone menu could still be reached by keyboard.
- The header hid behind the "Viewing as" banner when scrolling.

## Staging checks (NOT RUN)
On a real iPhone, an Android phone, a tablet and a desktop: sign in, open every screen, use Back and refresh,
Take Attendance with a real QR, Reports with real data, Recovery Center, Zoom Account Logins, and timetable PNG export.

## Evidence (local, synthetic data)
- Full test suite on the merged code: 3,196 tests, 3,195 pass, 0 fail, 1 expected skip. Build and lint pass. Type check: 44 errors, same as before.
- Every screen at 1440, 820 and 390 px for Main Admin and Teacher: no sideways overflow.
- 15 navigation checks (Back, Forward, refresh, links, drawer, tab bar) on the vinext dev server with synthetic API data.
- `scripts/verify-reports-v2-browser.mjs` passes. It was already out of date (Settings text, a missing Zoom reply) and was repaired here.
- NOT RUN: staging, real devices, Safari, timetable PNG export, a student QR check-in with a valid link.
- Notion was not read; writeback is pending.
