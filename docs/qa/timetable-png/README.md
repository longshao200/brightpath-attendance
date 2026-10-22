# Weekly Timetable PNG export

Baseline `origin/main`: `84e561954a5b954f3fb3e87e6af2030bc1fb2550`.
Branch: `feature/timetable-png-export`.
Live BrightPath Current Requirements, Decision Log, QA Evidence and Change Impact
pages were consulted on 22 October 2026. The user's PNG request supersedes the
older timetable PDF output requirement only.

## Change impact (TIM-01)

Both Main Admin and Teacher use the existing `TeacherTimetable` component.
Its existing export button now identifies PNG with an image-file icon; toolbar
structure and the rest of the Timetable UI are unchanged. The common button gains
an additive PNG format; default PDF and Excel names, icons, colors, locks and
report downloading are unchanged and covered by regression tests.

`lib/timetable-png-export.ts` replaces the timetable-only PDF exporter. It reuses
its offscreen clone, full-width capture, font readiness, neutralized sticky
positions, clone-only wrapped-text lane expansion and 2x rasterization. Instead
of JPEG encoding and A4 page slices, the complete canvas is copied intact into
one lossless PNG with the existing BrightPath / Weekly Timetable heading.
Ordinary PNGs are at least 3680 pixels wide. Dates remain in the seven day rows;
filename retains the selected week's ISO start date.

The export does not mutate the live grid. It captures the already-authorized,
filtered dataset, retaining Class/slot/occurrence identity, schedules, Teacher,
subject, dates, type/status badges, platforms and colors. No data, API, role
scope, attendance/history, Zoom/Calendar, migration or other PDF report renderer
is changed. The obsolete timetable-PDF source assertion and visual runner actions
now follow PNG output; all Class/Student PDF regressions remain.

Capture/encoding/save errors keep the existing retry UI and duplicate-click
protection. Temporary clone, output canvases, link and blob URL are cleaned up.
There is no new feature flag, provider call or deployment requirement.

## Local validation

- Focused tests: 43/43 PASS, no skips.
- Separate `npm run build`: PASS.
- `npm run lint`: zero errors; two existing unused-variable warnings in
  `app/page.tsx` and `components/zoom-import.tsx`.
- Full `npm test -- --test-concurrency=4` (including build): 2173/2173 PASS,
  no failures or skips.
- Whitespace/conflict-marker scans: PASS.

The local full suite uses the existing isolated databases and a SQLite CLI under
`/tmp/brightpath-sqlite/usr/bin` on PATH; no project dependency change is needed.

## Browser and visual verification

Run `node scripts/verify-timetable-png.mjs` with installed dependencies and
`/usr/bin/chromium`. Default output is `/tmp/brightpath-timetable-png`;
`QA_OUTPUT_DIR` overrides it. All data is synthetic and the server is local.

Both roles passed normal, wide (01:00 and 23:59), narrow half-hour cards,
dense overlapping lanes and empty-week scenarios. Mobile-width export was
included. [Recorded dimensions/counts](browser-results.json) cover all ten cases.
The PNGs were generated and visually inspected for both roles; ordinary samples
are in [samples](samples). The full Monday–Sunday content, dates, header and
first/last time columns remain visible and aligned without cropping. Short
cards retain existing duration-proportional widths and clone-only text wrapping.
Full-resolution PNGs can be zoomed without JPEG artifacts.

Browser assertions check:

- Exactly one PNG download per action, including a repeated click.
- PNG signature, original filename, full 2x dimensions and all seven dates.
- All lesson cards fit within the captured image bounds, including Sunday and
  first/last hour; actual PNG background pixels match their source card colors.
- Live grid HTML is identical before/after export.
- Teacher exports exclude the unrelated Teacher's private Class.
- Main Admin platform and Teacher selectors restrict the exported cards exactly.
- Encoding failure removes the clone, displays the existing error and allows
  a successful retry.

Existing timetable tests retain multi-teacher/slot and Substitute visibility
rules. Existing PDF/Excel button regressions protect other report exports.

## Delivery and staging

Review the Draft PR and CI before separately approved staging deployment and
real-role QA. Real staging PNG downloads, target mobile/desktop image viewers
and production release are NOT RUN. Local synthetic evidence is not staging
acceptance. No merge or deployment was performed by Codex.
