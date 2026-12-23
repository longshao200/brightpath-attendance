# Zoom account logins in Settings

The Main Admin can save the Gmail and password used to sign in to each visible
Zoom account (Zoom Account 1, Zoom Account 2 = `ZOOM_ACCOUNT_4`, Zoom Account 3)
and tick which Teachers may see them. A Teacher sees a "My Zoom Accounts" card
in Settings with only the ticked accounts.

## Rules

- Passwords are stored only as AES-GCM ciphertext. The account key is bound as
  additional data, so a ciphertext cannot be moved to another account row.
- Listing never returns a password. "Show password" is a POST to
  `/api/zoom-account-logins/reveal`, which checks on every call that the Teacher
  is ACTIVE and ticked for that exact account, then writes
  `ZOOM_ACCOUNT_PASSWORD_VIEWED` to `audit_logs`. The page hides it after 30 s.
- Only the real Main Admin (not Enter Teacher View) can save or remove details.
  In Enter Teacher View the Main Admin sees what that Teacher sees.
- Saving with a blank password keeps the stored one. The ticked Teacher list is
  replaced in the same batch as the save.
- The tables have no foreign keys. Teacher permanent removal deletes that
  Teacher's viewer rows. A disabled Teacher loses access immediately.
- These tables are not part of System Recovery snapshots.
- Nothing here calls Zoom, Google Calendar or changes class mappings or the
  Zoom API client credentials.

## Before staging can use it

1. Apply migration `0041_zoom_account_logins` (PostgreSQL) through the normal
   reviewed migration workflow.
2. Add the Worker secret `ZOOM_CREDENTIAL_ENCRYPTION_KEY`: base64 of 32 random
   bytes, for example from `openssl rand -base64 32`. Keep a copy somewhere
   safe; if the key is lost or changed, saved passwords must be entered again.
   It is not in `secrets.required`, so deploys do not fail without it; saving
   and showing passwords return 503 until it is set.

## Manual QA (staging)

| ID | Steps | Expected |
| --- | --- | --- |
| ZL-01 | Main Admin, Settings: fill Zoom Account 1 Gmail + password, tick Teacher A, Save | "Saved."; password field clears; Current password can be shown |
| ZL-02 | Teacher A, Settings | "My Zoom Accounts" lists Zoom Account 1 only; Show password works; hides after 30 s |
| ZL-03 | Teacher B (not ticked), Settings | Card says no account shared; POST reveal for Zoom Account 1 returns 403 |
| ZL-04 | Main Admin unticks Teacher A, Save; Teacher A reloads | Account gone; reveal returns 403 |
| ZL-05 | Main Admin changes Gmail only, password blank | Gmail updated; old password still shown |
| ZL-06 | Main Admin Remove login | Teachers no longer see it |
| ZL-07 | Disable Teacher A | Teacher A cannot sign in or reveal |
| ZL-08 | Main Admin, Enter Teacher View as Teacher A | Sees Teacher A's card; cannot save |
