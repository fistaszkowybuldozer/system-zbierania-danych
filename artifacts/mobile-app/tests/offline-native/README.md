# Native offline-auth acceptance gate

**Status: not device-verified.** These Maestro flows and manual checkpoints use
the real app, Clerk, SecureStore, AsyncStorage, OS process lifecycle, and API.
The Node tests are a separate fast regression layer, not evidence of native
acceptance. Do not label this gate passed until the evidence matrix below is
complete. This gate is independent of OCR, camera tests, and web preview repair.

## Prerequisites

- A physical iPhone and Android phone with a **standalone, bundled test build**
  of this app, including its fonts/assets and JS. Do not use Expo Go or a
  development build that must fetch JS from Metro after force-close: that tests
  the packager's availability instead of offline auth. A simulator run can
  complement but does not replace the physical-device run.
- Maestro installed on the device host. Use the actual native bundle/package
  identifier as `APP_ID`; this repository does not currently declare one.
- An isolated development API/database and two dedicated operator/admin accounts
  A and B with distinct Clerk user IDs. Viewers cannot create records.
  Run only against development. Do not disable authentication, seed cached auth,
  mock API responses, clear app data, or uninstall between phases.
- A new ASCII `RUN_ID` per scenario/platform, e.g. `native-ios-20261017-001`.
  Use a clean queue for A. Never reuse titles from an earlier run.
- Sign in interactively on the phone; do not put login credentials, bearer tokens,
  or SecureStore contents into Maestro YAML, shell history, recordings, or Git.
  Provide secret configuration through the normal secrets mechanism.
- An authorized operator able to expire/revoke **only A's test session** while
  the phone is disconnected, and run the read-only SQL against the same dev DB
  used by the device. Do not change tenant-wide session settings for this test.

Run the commands below from `artifacts/mobile-app` on the device host:

```sh
maestro --device <device-id> test -e APP_ID=<native-id> -e RUN_ID=<unique-run> \
  tests/offline-native/flows/cold-start.yaml
maestro --device <device-id> test -e APP_ID=<native-id> -e RUN_ID=<same-run> \
  tests/offline-native/flows/reconnect.yaml
```

Run these **separately**, switching radios between them as described below.
Do not run the entire flows directory: `create-record.yaml` is a helper and
reconnect requires a deliberate OS network change. Capture host test output in
an ignored local output directory, not in the repository.

## 1. Valid session: cold-start, persistence, exactly once

1. Online, sign in as A. Visit records and Add; wait for tags and a successful
   authenticated API response. Return to records. This populates the real Clerk
   resource/token caches and optional tag cache. Verify the queue is empty.
2. Force-close the app. Enable airplane mode **and explicitly disable Wi-Fi**;
   airplane mode alone can leave Wi-Fi connected. Confirm no cellular, Wi-Fi,
   Ethernet/USB network, or VPN route reaches the API. Keep the device host's
   network available for the independent server check.
3. Run `cold-start.yaml`. It cold-starts without clearing data, requires the
   authenticated records screen, creates three distinct records through the
   production Add screen, force-closes, restarts offline, and requires all three
   pending records again. A login screen, spinner, missing record, disabled save,
   storage error, or process crash is a failure, not a skip.
4. Confirm cached tags are available on Add (when A has tags), and that records
   can also be saved without tags. Return to records. Run `server-count.sql`;
   all three titles must still have **zero** server copies.
5. Restore network in OS settings without clearing app data or signing in again.
   First foreground the existing app and wait up to 90 seconds: the production
   foreground/reconnect timer must drain the queue without a manual retry.
   Then run `reconnect.yaml` to exercise extra retry and restart.
6. Run `server-count.sql`: require **exactly one** copy of each title, A as owner,
   `mobile` source, and the expected content. A “synchronized” UI label is not
   enough. Wait at least 30 seconds (two reconnect intervals), foreground and
   retry again, and run SQL again: the same three record IDs must remain, with
   one copy each. Retain a redacted ID/count snapshot for comparison.

## 2. Expired session: no loss and recovery under the same account

Use a fresh run ID and repeat scenario 1 through the offline restart, leaving
three records pending.

1. While the phone remains offline, have the authorized operator revoke A's
   specific test session remotely (or wait for its documented actual expiry).
   Do not simulate expiry by changing the phone clock or faking a 401.
2. Cold-start offline again. A server-side revocation cannot be discovered
   without connectivity. If cached access is still valid locally, the same
   queue must remain visible. If Clerk already knows the session expired and
   shows login, it must not erase the queue. Record which behavior occurred.
3. Restore network. Allow Clerk to discover revocation. Confirm uploads cannot
   succeed using the expired session; SQL still shows zero copies. If the app
   remains on records, require the real expired-session error and three pending
   records. If Clerk redirects to login, require login and no data loss after
   reauthentication. Do not accept a spinner, silent queue deletion, or uploads
   owned by a different account.
4. Sign in online as **A** again. Require all three to synchronize, and the SQL
   oracle to report one copy each under A. Restart and retry, then recheck counts.

## 3. Switch accounts while A has unsent work

Use another fresh run ID and repeat scenario 1 through the offline restart.

1. Revoke A's session remotely **before** restoring network so reconnect cannot
   drain A's queue before the account switch. Restore network, then sign out if
   necessary. Accept the production “pending records will be kept” confirmation.
   Confirm SQL still reports zero copies for A's titles.
2. Sign in as B. Confirm A's pending titles are absent, A's cached tags are not
   shown as B's, and no A record is uploaded as B. Check the full list, not just
   the first viewport. Cold-start B and repeat the isolation checks.
3. Switch off all device network routes while B is signed in. Through the real
   Add screen create a separate title `<run>-B`, force-close, and restart.
   Require only B's queued record, not A's. Restore network and confirm one B
   server record owned by B and still zero server copies of A's three titles.
4. Sign out B and sign in A. A's three queued records must return and synchronize
   once under A. Run the SQL oracle and check B's distinct record separately.
   Switch back to B, restart and retry: no A queue or cached data may reappear.

## Required evidence / SDK-upgrade gate

For **each** iOS and Android physical-device run, retain a sanitized report with:

| Evidence | Required result |
| --- | --- |
| Device, OS, app build, source revision | Exact tested configuration |
| Installed Expo / React Native / Clerk versions | Before and after any upgrade |
| Actual session expiry/revocation mechanism | Real Clerk test-session event |
| Scenario 1 cold-start, offline save, second restart | Pass / fail + host output |
| Scenario 1 automatic foreground reconnect | Pass / fail + elapsed time |
| Scenario 1 independent server counts and IDs, twice | Exactly one each under A |
| Scenario 2 expired-session retention and A reauth | Pass / fail + server counts |
| Scenario 3 A/B isolation, including B restart | Pass / fail + server ownership |

Re-run all three scenarios whenever `@clerk/expo`, Expo, SecureStore,
AsyncStorage, `_layout.tsx`, or `OfflineRecordsProvider.tsx` changes. In particular,
`__experimental_resourceCache` is not a stable Clerk contract. The fast
`offline-layout.test.mjs` check catches accidental removal or web enablement,
but only a device run can detect SDK cache-format or native-storage changes.

Do not attach secrets, emails, account IDs, or user records to committed evidence.
No completed native results are claimed by adding these test files.
