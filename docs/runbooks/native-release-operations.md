# Native release operations (spec 102)

The release pipeline's obligation ends at store-ready, digest-recorded
artifacts. Everything on this page is the OPERATOR ceremony: store accounts,
signing identities, association files, review submission, rollout. None of it
is automated, because all of it involves external accounts, review timelines,
and judgments a pipeline cannot make.

## What the pipeline hands you

Per release tag, the record PR's artifact table lists per channel:
`channel · artifact · sha256 · signed`. Rules:

- The Android `.aab` is signed with the **upload key** (Secret Manager,
  spec-097 delivery). `signed: true`.
- The iOS artifact is an **unsigned** archive export (`signed: false`) — the
  Apple distribution identity is operator-held and never enters CI.
- A row exists only for an artifact whose build AND smoke job passed. A
  missing row is a failed release; do not ship around it.

Verify the digest of anything you are about to upload:
`shasum -a 256 <artifact>` must equal the record row. If it does not, you are
not holding the released bytes — stop.

## One-time setup (per tenant, per store)

1. **Apple**: App Store Connect app record under the tenant's iOS `appId`
   (from `tenants/<id>/manifest.json` → `native.ios.appId`); note the Team ID.
   Distribution certificate + provisioning profile stay in the operators'
   keychain custody — never in the repo, never in CI secrets.
2. **Google Play**: app record under `native.android.appId`. Enroll in Play
   App Signing; the CI upload key's certificate is registered there. The
   upload key itself lives in Secret Manager under the spec-097 registry.
3. **Association files** — the tenant origin must serve both documents or
   passkeys (R3) and deep links (R5) silently degrade on native:

   ```bash
   node scripts/native/generate-association-files.js --out /tmp/assoc \
     --tenant <id> --team-id <APPLE_TEAM_ID> \
     --android-cert-sha256 <APP_SIGNING_CERT_SHA256>,<UPLOAD_CERT_SHA256>
   ```

   Deploy the two files to `https://<tenant-domain>/.well-known/` (served
   `application/json`, no redirect, CDN-cacheable). Placeholder output
   (missing team id / fingerprint) is deliberately rejected by both
   platforms — fill both flags before deploying. Re-deploy whenever an appId
   or signing certificate changes.

   The **app signing** certificate (Play Console ▸ App integrity) is the one that
   counts for members: Play re-signs every install with it. With only the upload
   certificate listed, a build you sideload can use passkeys and one from Play
   cannot.

   Check what the origin really serves. The web server answers an unknown path with
   the app's own page and status 200, so look at the body, not the status:

   ```bash
   curl -sS https://<tenant-domain>/.well-known/apple-app-site-association | jq .webcredentials
   curl -sS https://<tenant-domain>/.well-known/assetlinks.json | jq '.[].target'
   ```
4. **Store-policy review checklist** (before FIRST submission, spec
   assumption): the mini-app section runs verified JS in the app's own web
   runtime (permitted model on both stores) — have the spec-073 verification
   summary ready for review questions; wagering surfaces may need
   jurisdiction declarations per store program. If a reviewer objects to a
   surface, the per-tenant/platform disable switch (spec FR-014) answers it
   by configuration, not an emergency release.

## Per-release ceremony

1. Confirm the release record PR is merged and its artifact rows are green.
2. **Android**: download the recorded `.aab`, verify the digest, upload to
   the chosen Play track (internal → closed → production). Play App Signing
   re-signs for distribution; the record still pins what we built.
3. **iOS**: download the recorded archive, verify the digest, open in Xcode
   (or `xcodebuild -exportArchive`) with the distribution profile, sign, and
   upload via the organizer/Transporter. The signed IPA's digest will differ
   from the record row (signing rewrites the bundle) — the record pins the
   ARCHIVE; note the uploaded build number matches the record's version
   derivation (`major*1e6 + minor*1e3 + patch`).
4. TestFlight / internal testing tracks are consumers of the same artifacts —
   same verification, smaller audience.
5. Update the support floor when a release retires older builds: publish
   `/.well-known/fairwins-native-support.json`
   (`{ "minimumVersion": "X.Y.Z", "updateUrl": "<store page>" }`) on the
   tenant origin. Absence of the file means "no floor claimed" — the app
   shows nothing (FR-015 is honest in both directions).

## Staged manual validation (device-bound flows)

CI's emulator/simulator smoke covers launch, sign-in gating, one live read,
and the lifecycle lock re-prompt. What only a physical device proves — run
before any store submission, record outcomes on the release issue:

- Passkey ceremony end-to-end on iOS and Android hardware, INCLUDING the PRF
  output check: sign in with a web-created passkey and confirm the same
  account (addresses match). A ceremony that signs in but cannot derive keys
  is a red stop (research R3a). Steps below.
- Ledger over Bluetooth per
  `docs/runbooks/hardware-wallet-staging-validation.md` (native addendum).
- A share link from a messaging app landing on the linked surface through the
  unlock gate; the same link on a clean device serving the web app.

### Passkey device protocol

`src/test/native/passkeyBridge.test.js` runs the plugin's real JavaScript and
Capacitor's real bridge script, so what we SEND and how we read the answer is
covered. The Swift and Java halves, the operating system and the domain
association are not. Run this on one iPhone below iOS 17.4 if you have one, one on
the current iOS, and one Android phone with a Play-installed build. Record device,
OS version, build and result for each step.

**A CI artifact cannot pass step 4.** `.github/actions/native-prepare` builds the web
bundle without `VITE_BUNDLER_URLS_*` or any other public setting, so no network can
carry a passkey transaction and the app refuses before the passkey is asked. Mark step
4 "not possible on this build" until the native build gets the same settings as the
web build (tracked separately), or use a build made with them. Other surfaces that need
a setting are absent for the same reason; that is not a passkey fault.

1. **Sign up.** The sheet names the tenant's domain. The app opens on an account.
2. **Sign out, sign in again.** Same address.
3. **Web to app.** Sign in with a passkey made on the tenant's web app and synced to
   the phone. Same address as on the web. Then the reverse.
4. **Sign something** (not on a CI artifact, see above). Send a small transfer, and sign a
   message under Protect ▸ Verify and check it there. These are two separate paths to
   the passkey.
5. **App lock.** Turn it on, leave the app, return, unlock. Then, with the lock on and the
   app open, start something that asks for the passkey. The lock listens for the app
   leaving the foreground (`lib/native/lifecycle.js`: `willResignActive` on iOS, `pause`
   on Android), and the system's own Face ID or passkey sheet may count as that. Record
   whether the lock closes over the app while the sheet is up, whether the action still
   completes, and whether unlocking locks it again.
6. **Dismiss the sheet** at sign-in. The app returns to the choice and shows no error.
   On Android the cancellation is recognised by a few exact English sentences, and
   anything else is shown as an error. Also try it with the phone in another language,
   and record any text that appears.
7. **Leave the sheet open for more than 30 seconds** while signing in with a saved
   passkey, then finish. It must sign in, and no second sheet may open. The app gives up
   after two minutes; after that, a new try while the first sheet is still open is
   refused by the iOS plugin.
8. **Encryption keys.** Open a feature that needs them (Bitcoin, or a private wager).
   A build without settings has no Bitcoin; use Recovery ▸ Encryption key phrase there.
   On Android it must open what the same passkey opens on the web. **On iOS it cannot
   work with `@capgo/capacitor-passkey` 8.5.1**: its Swift side neither sends nor
   returns PRF. Sign-up, Recovery, Bitcoin and
   the direct wager form must say so before you act, and offer no button for it. Making an
   open challenge must still work there (not on a CI artifact), and must tell you to keep the
   four words yourself.

Known risk for iOS 17.4 and later, not settled by reading: there the plugin builds the
request with `ASPublicKeyCredentialClientData`, the interface Apple provides for web
browsers. If step 1 fails with an authorization or entitlement message while the
association file is served correctly, that is the first suspect, and it needs a change
in the plugin: no request from the app avoids that branch.

"Passkeys are not available: …" followed by a sentence about the domain means the
association file, the app id, or the signing certificate does not match.
