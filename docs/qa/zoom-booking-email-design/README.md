# Zoom Booking email presentation

Baseline: latest fetched main `3ca2cbf4a9bb6d5fd54aee7e7884c44c697257f2` (including merged PR #260). Branch: `design/zoom-booking-email`. The current requirements, decision log, QA register and impact map were consulted through the Notion connector. This is a presentation-only task, using the supplied design reference.

## Change and protected behavior

Only `lib/zoom-booking-email.ts` changes in production: a pure HTML renderer replaces the previous unstyled fragment. It adds a BrightPath blue wordmark/header, Pending Approval badge, heading, booking detail panel, prominent Review Booking CTA and automated/no-reply footer. Dates and booking-type labels are made human-readable in HTML; the saved values, plain-text alternative and subject remain unchanged.

The renderer consumes the same six details and the exact same review URL. No edit to the PENDING insert hook, winning-insert dedupe, recipient query, Resend transport/configuration, idempotency key, waitUntil/failure handling, timeout, approval permissions or review navigation. No Zoom/Replacement/Cancel/Restore, Calendar, V2, Attendance, database or schema change.

Direct consumers: the HTML alternative of the existing Main Admin notification, through existing Resend delivery. Conditional: recipient email-client rendering and existing provider availability. Protected QA: ZM-01/04/08, AUTH-03, CAL-05 and HIS-03; existing notification/permission/lifecycle regressions remain in the full suite. No new business rules or tracking links.

## Email compatibility

- Table layout with explicit widths, cellpadding/cellspacing, inline colors/fonts/spacing and bgcolor fallbacks; max-width 640px with an Outlook/MSO fixed-width wrapper.
- Fluid card and full-width button; media-query enhancement stacks details below 480px. The two-column inline fallback still fits a 320px viewport when head styles and body attributes are removed.
- Standard Arial/Helvetica fonts, semantic heading and descriptive button, readable contrast, hidden preview text, explicit Malaysia time and a 56px-high button in the local browser.
- No remote images, fonts, scripts, forms, flexbox or grid. Dynamic details and href attributes remain escaped. Normal HTML is approximately 7.5KB, below Gmail clipping thresholds.
- Gmail-compatible HTML/CSS conventions and fallback verified locally. **Actual Gmail inbox/app, Outlook Word engine and other native email-client rendering are NOT RUN.** No real Resend delivery or mailbox access was used.

## Rendered evidence

The preview harness calls the actual `notifyPendingZoomBooking` function with a fake database and transport, captures the generated HTML, then uses real Chromium. The preview data is a sample matching the reference, with an inert `brightpath.example.test` URL and synthetic booking ID; it is not a live approval link.

- [Generated HTML](preview.html)
- [Desktop screenshot](desktop.png)
- [Mobile screenshot](mobile.png)
- [12 render checks](render-checks.json)
- [Review-link browser permissions](review-link-browser.json): logged-out Admin, signed-in Admin and Teacher PASS.

Widths: 320, 375, 414 and 800px, each with normal content, long unbroken/Chinese names and special characters, and head/body-style stripping. All 12 PASS: no horizontal overflow, correct review href, mobile stacking where enabled, usable table fallback, inherited inline font, generous CTA target, no injected elements, no external requests or page errors. Desktop and mobile screenshots were visually inspected.

## Verification

Focused email tests: **21/21 PASS**, zero failures/skips. Existing integration cases cover Extra/Replacement with SQLite/PostgreSQL, exactly one notification on the winning insert, sequential/concurrent retries, new request delivery, nonblocking provider failures, unchanged recipient/configuration, unauthorized saves and Main Admin immediate bookings. Added assertions freeze the existing subject and exact plain text; presentation tests cover content, safe escaping, review link, layout fallbacks and future booking-type display.

Full `npm test` (including `npm run build`): **1976/1976 PASS**, zero failures/cancellations/skips, 326.4 seconds. `git diff --check` and tracked/untracked conflict-marker scan: **PASS**. Lint: **0 errors, 2 existing unused-variable warnings**, unrelated to this template. Live sending, staging deployment and real inbox QA: **NOT RUN**. No merge or deploy.

Reproduce locally without sending email:

```sh
node --test tests/zoom-booking-email-presentation.test.mjs tests/zoom-booking-email.test.mjs tests/email-notifications-v1.test.mjs
node scripts/preview-zoom-booking-email.mjs
node scripts/test-zoom-booking-email-browser.mjs
npm test
npm run build
npm run lint
git diff --check
```

Notion QA writeback for this presentation task is pending. This repository report and the Draft PR contain the verified evidence.
