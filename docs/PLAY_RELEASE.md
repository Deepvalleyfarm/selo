# Releasing on Google Play

Package `selo.Nachipa01`. App changes on `main` are tested, built, signed and put on **Internal testing** by
`.github/workflows/play-internal.yml`. Moving a release to Production is always done by a person in Play Console.

Do the first release in this order. Step 3 must come before anyone installs from Play.

## 1. Before the first release

1. Merge this branch, then deploy functions, Firestore rules and hosting (Actions → *Deploy to Firebase*). Without the
   deploy, *Delete account* in the app and https://selonachipa.com/delete-account don't work.
2. Open https://selonachipa.com/delete-account and delete a test account with it.

## 2. GitHub secrets

Settings → Environments → **New environment** `play-internal`. Under *Deployment branches* allow only `main`, then add
these as environment secrets. Until the first four are there (and, to upload, the last one) the workflow stops with a "skipped" notice and does nothing.

| Secret | What it holds |
|---|---|
| `SELO_KEYSTORE_B64` | The keystore **file itself** as base64, not its name: `base64 -w0 your-key.jks` (on a Mac: `base64 -i your-key.jks`) |
| `SELO_KEYSTORE_PASSWORD` | Password of the keystore |
| `SELO_KEY_ALIAS` | Name of the key in it |
| `SELO_KEY_PASSWORD` | Password of the key |
| `MAPS_ANDROID_API_KEY` | Optional. Maps SDK for Android key. Without it the workflow shows a warning and the app uses OpenStreetMap |
| `PLAY_SERVICE_ACCOUNT_JSON` | The whole JSON key file from step 5 |

Never put any of these in the repository: it is public. Check the key before you use it:

    keytool -list -v -keystore your-key.jks -alias YOUR_ALIAS

SHA-256 must be `98:C8:E2:78:35:C0:F4:B2:FE:79:50:70:E0:29:4B:C4:11:AF:DB:7A:68:83:53:9C:78:AC:84:4A:62:AD:8C:B0`. The
workflow checks this too and stops on any other key. Keep a copy of the keystore and passwords somewhere safe offline.

## 3. Give Play the existing signing key

People who installed the APK directly can update from Play without uninstalling only if Play signs with the **same**
key. By default Play makes a new one, so change it before the first bundle is rolled out:

1. Play Console → Create app (name SeloNaChipa).
2. Test and release → App integrity → Play App Signing → **Change signing key** (the wording varies) → *Export and upload
   a key from Java keystore*.
3. Download Google's PEPK tool from that page and run the command it shows with your keystore. Upload the file it makes.
4. Check that the *App signing key certificate* on that page shows the SHA-256 above. **If it doesn't, stop.** Once
   people have the app from Play this can't simply be put right.

The same key also stays the upload key. You can register a separate upload key later; then update the secrets and
`RELEASE_CERT_SHA256` in the workflow. Because the signing certificate doesn't change, App Check (Play Integrity), the
Maps key and app links keep working. In Firebase → App Check, link Play Integrity to the Play Console's Cloud project.

## 4. First upload, by hand

Google's API can't make the first release.

1. GitHub → Actions → *Google Play (internal testing)* → Run workflow, with **Upload** unticked.
2. Download the artifact from the run and unzip it.
3. Play Console → Internal testing → Create new release → upload `app-release.aab`, add testers, roll out.
4. On a phone that has the directly installed APK, open the testers' link and update. It must update without uninstalling.

## 5. Service account for the automatic uploads

1. Google Cloud Console: choose a project (a separate one from `mabala-f2d65` is best), turn on **Google Play Android
   Developer API**, and create a service account with no Cloud roles. Keys → Add key → JSON.
2. Play Console → Users and permissions → Invite new user → the service account's email. Give it this app only, with
   **Release apps to testing tracks** and *View app information*. Don't give it production access.
3. Save the JSON as `PLAY_SERVICE_ACCOUNT_JSON`, then delete the downloaded file.

From now on each push to `main` that changes `android/` arrives on Internal testing. While Play still treats the app as a
draft, it arrives as a draft release that you roll out by hand.

**Version codes** are 1000 + run number × 10 + attempt, so they always rise. Don't rename the workflow file without raising
`VERSION_BASE`. Never upload a bundle by hand with a higher number. `versionName` is still set in `android/app/build.gradle.kts`.

## 6. Play Console forms

- **Data safety → account deletion URL:** `https://selonachipa.com/delete-account`
- **Data safety → data kept:** account details and ID documents for up to 1 year, payment and tax records for up to 10.
- **Permissions:** Play asks for a reason for full-screen notifications (rider job alerts) and location while the app is
  in the background (riders online). It may also ask about drawing over other apps.
- **App access:** give the reviewers a test number, its PIN, and how to get past the SMS code.

## 7. Moving a release to Production

1. Test the version from Internal testing: log in, buy, pay, rider job, delete a test account.
2. Play Console → Internal testing → the release → **Promote release** → Production.
3. Write the release notes and start with 10–20% of people. Watch *Android vitals*, then raise it.
4. If something is wrong, halt the rollout, fix it and release a higher version. Play can't go back to an older one.

A new personal developer account may have to run a closed test before Production is offered. Play Console says if so.

## 8. Update prompts

People with a Play install are offered a new version in the app (at most every 3 days). It downloads in the background and
asks for a restart. APKs installed directly don't get this prompt, but the minimum version below applies to them too.

To go further, set `platformConfig/appVersion` in the Firestore database
`ai-studio-611c950c-febe-47c1-afff-35dcb0788339` (Firebase Console). All values are numbers except the message:

| Field | Meaning |
|---|---|
| `latestVersionCode` | Newest version **everyone** can get from Production. Required: without it nothing is limited |
| `immediateBelow` | Older versions get Play's full-screen update |
| `minVersionCode` | Older versions stop working and show only *Update SeloNaChipa to continue* |
| `message` | Optional text on that screen |

- Set `minVersionCode` only when an old version is unsafe or can't work any more, and only once the new one is at 100%.
- It takes effect at once, also for a rider on a delivery. Use a quiet hour.
- A minimum above `latestVersionCode`, a value that isn't a whole number, a missing document or a phone that is offline
  means no limit. To undo a mistake, delete `minVersionCode`.
- Version 7.62.0 (106) and older don't have this check, so they can't be blocked this way.

## 9. Server changes must keep working with older apps

Phones update days or weeks late, and some never do. Functions, rules and hosting go live for everyone at once.

- Add fields and functions; don't rename, remove or change the meaning of ones a released app uses.
- A new input must be optional, with a default that does what the old app expects.
- Tighten Firestore rules only after the versions that need the old rule are gone.
- To remove something: release an app that doesn't use it, wait until few people are left on older versions, raise
  `minVersionCode`, then remove it from the server.
- Deploy the server first, then promote the app that needs it.

## 10. Account deletion

Code: `functions/src/accountDeletion.ts` (what happens) and `accountDeletion-rules.ts` (what blocks it, what is kept).

- In the app and with a code plus PIN on the website, the account is deleted at once. Without the PIN it waits 14 days,
  and logging in cancels it, because a phone number can be taken over by someone else.
- Open orders, trips, bookings, disputes, payouts and a balance that can be withdrawn all block it.
- A balance under the minimum withdrawal needs the person's agreement. It is recorded in `accountDeletions/{uid}` as `unclaimedNgwee`.
- A copy of the profile and ID documents is kept in `closedAccounts/{uid}` for `retainDays` (365), then deleted by
  `scheduled_accountDeletions`. Change `retainDays` or `coolingDays` in `platformConfig/accountDeletion`; the texts on the
  web page, in the app and in the Privacy Policy must then say the same.
- Sign-in is shared with Mabala. A record with an email, phone number, provider or any claim that isn't ours is never deleted.
- Not automated: deleting payment and tax records after 10 years, and archived activity logs in Cloud Storage.
