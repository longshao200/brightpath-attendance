# Attendance History and Reports date controls

Main Admin and Teacher use the same compact date control: Today, previous/next period, calendar picker and Week/Month. On narrow screens, Week/Month moves below the date navigation. Custom bounds remain available in the picker; Attendance History also retains All Dates and open-ended bounds, with navigation disabled when no complete range is selected.

The default remains the current Malaysia month. Weeks remain Monday–Sunday with inclusive bounds. Navigation advances by one selected month, week or complete custom period. The report PDF request keeps its existing `start`/`end` parameters and permissions.

Class Student List remains month-only: This Month, previous/next month and a month picker. Its `month` parameter filters applicable schedules; the PDF still lists the current active roster with the existing month/title/filename behavior.

Lesson cards reuse the existing Teacher badge and Calendar state component. Retry is a circular refresh icon with an accessible label and tooltip. Pending disables repeat clicks, synced shows the Calendar check, and OFF/not-connected states do not show a false syncing indicator. Retry targets, authorization and provider logic are unchanged.

## Local checks and staging follow-up

Real Chromium checks used the actual report, History and lesson-card components with synthetic data at 1440, 375 and 320 px. There was no page or picker overflow or JavaScript error. Checks exercised week navigation/picking, month-only controls, a single Teacher badge, Calendar tooltips, pending/synced states and the exact retry target.

Staging has not been verified. After an approved deployment, check Main Admin and Teacher History/Reports, PDF downloads, and lesson-card Calendar states in the same staging round. Local browser checks do not establish real account connectivity or provider sync success. No migration or live provider operation is required by this UI change.
