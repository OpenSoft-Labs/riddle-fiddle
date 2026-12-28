# Desktop changelog

## v0.2.7
- Fixed: after an in-app update, many "Riddle Fiddle" processes could pile up and the app would not open. Only one copy
  of the app can run now (a second launch just focuses the open window), and the installer no longer launches the app
  a second time after an update.

## v0.2.6
- Update checks and the Help menu links now use the renamed GitHub repository (`riddle-fiddle`) directly instead of relying
  on GitHub's redirect from the old name.
- The website fix for long sentence-style answers (for example "nowhere") needs no update: the app loads the live site.

## v0.2.5
- Fixed: the Settings, About and Setup windows opened blank in v0.2.3 and v0.2.4. A hardening option
  (`grantFileProtocolExtraPrivileges` off) stopped the app reading its own bundled pages. It is back to the default; all
  other hardening stays (sandbox, context isolation, strict CSP, fuses, IPC sender checks).
- New: an automated test builds the packaged app and checks that those windows render and their scripts run.
- If you are on 0.2.3 or 0.2.4 the in-app update button is unreachable (that is the bug). Install v0.2.5 once by hand.

## v0.2.4
- Renamed to "Riddle Fiddle". The app keeps its existing data folder, so you stay logged in.

## v0.2.3
- Security hardening (Electron 45, sandbox, strict CSP, permission denial, IPC sender checks, https-only external links,
  fuses, isolated session, "Sign out and clear app data").
- Accounts support on the website side. Supersedes v0.2.1.

## v0.2.1
- App icon, guided Windows installer, first-run setup.

## v0.2.0
- In-app updates, Settings and About windows, native menu.
